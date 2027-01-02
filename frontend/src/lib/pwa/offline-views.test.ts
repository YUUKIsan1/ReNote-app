import "fake-indexeddb/auto"
import assert from "node:assert/strict"
import { beforeEach, test } from "node:test"
import { readFile } from "node:fs/promises"
import {
  clearListSnapshots, clearOutboxForUser, enqueueOutbox, listOutbox, markOutboxFailed,
  openDb, QueuedOfflineError, removeOutbox, sendOrQueue, updateFailedOutbox,
} from "./outbox.ts"
import { flushOutbox } from "./outbox-flush.ts"
import { MAX_BYTES, MAX_VIEWS, queuePatch, readCachedResponse, readViews, rebaseConflict, remember } from "./offline-views.ts"
import { latestVersion, replay } from "./replay.ts"
import { outboxCountLabel, summarizeOutbox } from "./outbox-status.ts"

const owner = "fixture-a"
const other = "fixture-b"
const docPath = "/api/v1/documents/7"
const taskPath = "/api/v1/tasks/4"
const journalPath = "/api/v1/journal_entries"
const document = { id: "7", title: "Title", body: "Body", updated_at: "v1", content_format: "page" }
const task = { id: "4", title: "Task", status: "pending" }
const patch = (path: string, data: unknown) => ({ path, method: "PATCH", body: JSON.stringify(data), idempotencyKey: crypto.randomUUID() })
const edit = (excerpt: string, version = "v1") => patch(docPath, { document: { excerpt, expected_updated_at: version } })
const transition = (status: string) => patch(taskPath + "/transition", { status })
const store = { list: () => listOutbox(owner), markFailed: markOutboxFailed, remove: removeOutbox }

beforeEach(async () => {
  await clearOutboxForUser(owner)
  await clearOutboxForUser(other)
})

async function rawCache() {
  const db = await openDb()
  try {
    const request = db.transaction("snapshots").objectStore("snapshots").getAll()
    return await new Promise<string>((resolve, reject) => {
      request.onsuccess = () => resolve(JSON.stringify(request.result))
      request.onerror = () => reject(request.error)
    })
  } finally { db.close() }
}

test("lists and opened details are owner scoped, searches and credentials are not persisted", async () => {
  await remember(owner, docPath, { document: { ...document, access_token: "credential" } })
  await remember(owner, "/api/v1/documents", { documents: [{ id: "7", title: "New", excerpt: "short" }] })
  await remember(owner, "/api/v1/memos?q=needle", { memos: [{ id: "1", memo_text: "Memo" }] })
  await remember(owner, taskPath, { task: { ...task, source_memo: { memo_text: "secret" } } })
  assert.equal((await readViews(owner, "documents", docPath)).results[0].body, "Body")
  assert.equal((await readViews(owner, "documents", "/api/v1/documents")).results[0].title, "New")
  assert.equal((await readViews(owner, "memos")).results[0].memo_text, "Memo")
  assert.equal(await readCachedResponse(other, docPath), undefined)
  assert.equal(await readCachedResponse(other, "/api/v1/memos"), undefined)
  assert.doesNotMatch(await rawCache(), /secret|credential|needle/)
})

test("a cached project list excludes a task moved to another project by a later read", async () => {
  const from = "/api/v1/tasks?project_id=12"
  const to = "/api/v1/tasks?project_id=13"
  const staying = { ...task, project_id: "12", scheduled_at: "2026-12-29T00:00:00Z" }
  const moving = { ...staying, id: "5" }
  const moved = { ...moving, project_id: "13" }
  await remember(owner, from, { tasks: [staying, moving] })
  await remember(owner, to, { tasks: [moved] })
  assert.deepEqual((await readCachedResponse(owner, from))?.data, { tasks: [staying] })
  assert.deepEqual((await readCachedResponse(owner, to))?.data, { tasks: [moved] })
})

test("cached task filters use updated statuses and types, including queued transitions", async () => {
  const path = "/api/v1/tasks?status=pending&delegation_type=code"
  const first = { ...task, delegation_type: "code" }
  const second = { ...first, id: "5" }
  const third = { ...first, id: "6" }
  await remember(owner, path, { tasks: [first, second, third] })
  await remember(owner, "/api/v1/tasks", { tasks: [
    first, { ...second, status: "approved" }, { ...third, delegation_type: "other" },
  ] })
  assert.deepEqual((await readCachedResponse(owner, path))?.data, { tasks: [first] })
  await queuePatch(owner, transition("in_progress"), first)
  assert.deepEqual((await readCachedResponse(owner, path))?.data, { tasks: [] })
})

test("queued task creations must match every active list filter", async () => {
  const path = "/api/v1/tasks?project_id=12&status=pending&delegation_type=code"
  await remember(owner, path, { tasks: [] })
  const match = { title: "Match", project_id: "12", delegation_type: "code" }
  for (const input of [match, { ...match, project_id: "13" }, { ...match, status: "approved" }, { ...match, delegation_type: "other" }]) {
    await enqueueOutbox(owner, { method: "POST", path: "/api/v1/tasks", body: JSON.stringify({ task: input }), idempotencyKey: crypto.randomUUID() })
  }
  const cached = await readViews(owner, "tasks", path)
  assert.deepEqual(cached.results.map(row => [row.project_id, row.status, row.delegation_type, row.offline_pending]), [["12", "pending", "code", true]])
})

test("timeline deadline acknowledgements only change the date of an existing matching task", async () => {
  const detail = { ...task, project_id: "6", description: "Task details", scheduled_at: null }
  const scheduled_at = "2027-01-02T03:04:05.123Z"
  const acknowledge = (date: string | null, project_id = "6") =>
    remember(owner, taskPath, { task: { id: task.id, project_id, scheduled_at: date } }, "PATCH")
  const cached = async () => (await readCachedResponse(owner, taskPath))?.data

  await acknowledge(scheduled_at)
  assert.equal(await cached(), undefined)
  await remember(owner, taskPath, { task: detail })
  await acknowledge(scheduled_at, "7")
  assert.deepEqual(await cached(), { task: detail })
  await acknowledge(scheduled_at)
  assert.deepEqual(await cached(), { task: { ...detail, scheduled_at } })
  await acknowledge(null)
  assert.deepEqual(await cached(), { task: detail })
  await remember(owner, taskPath, { task: { ...detail, title: "Updated" } }, "PATCH")
  assert.deepEqual(await cached(), { task: { ...detail, title: "Updated" } })
  await remember(owner, taskPath, undefined, "DELETE")
  await acknowledge(scheduled_at)
  assert.equal(await cached(), undefined)
})

test("eviction removes oldest reads, bounds large bodies and leaves other accounts alone", async () => {
  await remember(other, docPath, { document })
  await remember(owner, taskPath, { task })
  await new Promise(resolve => setTimeout(resolve, 5))
  await remember(owner, "/api/v1/memos", { memos: Array.from({ length: MAX_VIEWS + 1 }, (_, id) => ({ id, memo_text: "Text" })) })
  assert.equal((await readViews(owner, "tasks")).results.length, 0)
  assert.ok((await readViews(owner, "memos")).results.length <= MAX_VIEWS)
  await remember(owner, docPath, { document: { ...document, body: "あ".repeat(MAX_BYTES / 2) } })
  assert.equal(await readCachedResponse(owner, docPath), undefined)
  assert.ok(await readCachedResponse(other, docPath))
})

test("protected, unlocked and sheet bodies never enter storage, even after a queued edit or late GET", async () => {
  await remember(owner, docPath, { document })
  await queuePatch(owner, edit("draft-secret"))
  await remember(owner, docPath, { document: { ...document, protection_enabled: true, locked: false, body: "unlocked-secret" } })
  await remember(owner, "/api/v1/memos/3", { memo: { id: "3", protection_enabled: true, protection_label: "Label", memo_text: "memo-secret" } })
  await remember(owner, "/api/v1/documents/9", { document: { id: "9", content_format: "sheet", body: "sheet-secret" } })
  await assert.rejects(queuePatch(owner, edit("draft-secret")))
  await assert.rejects(queuePatch(owner, patch("/api/v1/memos/3", { memo: { memo_text: "memo-secret" } })))
  assert.deepEqual(await listOutbox(owner), [])
  assert.equal((await readViews(owner, "documents")).results[0].title, "Title")
  assert.equal((await readViews(owner, "memos")).results[0].protection_label, "Label")
  await remember(owner, docPath + "/protection", {}, "POST")
  await remember(owner, docPath, { document }, "GET", 1)
  assert.doesNotMatch(await rawCache(), /secret|Body/)
})

test("journal POST and task/document PATCH overlay cached rows and replay in insertion order", async () => {
  await remember(owner, docPath, { document })
  await remember(owner, taskPath, { task })
  const input = { entry_date: "2026-01-02", mode: "inner", body: "Journal" }
  await assert.rejects(sendOrQueue({ method: "POST", path: journalPath, body: JSON.stringify({ journal_entry: input }) },
    async () => assert.fail("offline"), { isOffline: () => true, readUserId: async () => owner, enqueue: enqueueOutbox }), QueuedOfflineError)
  await queuePatch(owner, transition("in_progress"), task)
  await queuePatch(owner, edit("first"))
  await queuePatch(owner, transition("approved"), { status: "in_progress" })
  await queuePatch(owner, edit("last", "v2"))
  const items = await store.list()
  assert.equal(items.length, 3)
  assert.equal(items[1].previousStatus, "pending")
  assert.equal(JSON.parse(items[2].body).document.expected_updated_at, "v1")
  assert.equal((await readViews(owner, "documents")).results[0].body, "last")
  assert.equal((await readViews(owner, "tasks")).results[0].status, "approved")
  assert.equal((await readViews(owner, "journal_entries", journalPath + "?date=2026-01-02")).results[0].offline_pending, true)
  const sent: string[] = []
  const result = await flushOutbox(store, item => replay(item, async path => path === docPath ? { document } : { task },
    async () => sent.push(item.idempotencyKey)))
  assert.deepEqual(sent, items.map(i => i.idempotencyKey))
  assert.equal(result.sent, 3)
  assert.deepEqual(await store.list(), [])
})

test("a retry keeps the original key, rechecks the server version and skips a new conflict", async () => {
  await remember(owner, docPath, { document })
  const pending = edit("local")
  await queuePatch(owner, pending)
  await enqueueOutbox(owner, { method: "POST", path: journalPath, body: "{}", idempotencyKey: crypto.randomUUID() })
  const before = await store.list()
  const attempts: string[] = []
  const flush = (version: string) => flushOutbox(store, item =>
    replay(item, async () => ({ document: { ...document, updated_at: version } }), async () => {
      attempts.push(item.idempotencyKey)
      if (attempts.length === 1) throw new TypeError("offline")
    }))
  assert.deepEqual(await flush("v1"), { sent: 0, failed: 0, remaining: 2 })
  assert.deepEqual(await store.list(), before)
  assert.deepEqual(attempts, [pending.idempotencyKey])
  assert.deepEqual(await flush("v2"), { sent: 1, failed: 1, remaining: 0 })
  const conflicts = await store.list()
  assert.equal(conflicts.length, 1)
  assert.equal(conflicts[0].conflict, true)
  assert.equal(conflicts[0].idempotencyKey, pending.idempotencyKey)
  assert.equal(conflicts[0].body, pending.body)
  assert.deepEqual(await flush("v2"), { sent: 0, failed: 1, remaining: 0 })
  assert.deepEqual(attempts, [pending.idempotencyKey, before[1].idempotencyKey])
})

async function failedTransition() {
  await queuePatch(owner, transition("in_progress"), task)
  const [row] = await store.list()
  await markOutboxFailed(row.id, "not_found", row.idempotencyKey)
  return (await store.list())[0]
}

test("manual outbox actions require the same owner, key, failure and conflict state", async () => {
  const item = await failedTransition()
  for (const stale of [
    { ...item, userId: other },
    { ...item, idempotencyKey: crypto.randomUUID() },
    { ...item, failedAt: item.failedAt! - 1 },
    { ...item, conflict: true },
  ]) {
    assert.equal(await updateFailedOutbox(stale, "retry"), false)
    assert.equal(await updateFailedOutbox(stale, "discard"), false)
  }
  assert.deepEqual(await store.list(), [item])
})

for (const first of ["retry", "discard"] as const) {
  test(`concurrent retry and discard only apply the first action (${first})`, async () => {
    const item = await failedTransition()
    const second = first === "retry" ? "discard" : "retry"
    assert.deepEqual(await Promise.all([
      updateFailedOutbox(item, first), updateFailedOutbox(item, second),
    ]), [true, false])
    const rows = await store.list()
    if (first === "discard") {
      assert.deepEqual(rows, [])
    } else {
      assert.equal(rows.length, 1)
      assert.equal(rows[0].idempotencyKey, item.idempotencyKey)
      assert.equal(rows[0].failedAt, undefined)
      assert.equal(rows[0].lastError, undefined)
      assert.equal(await updateFailedOutbox(rows[0], "discard"), false)
      assert.deepEqual(await store.list(), rows)
    }
  })
}

test("409 and changed task are held until explicit rebase, and the next change is checked again", async () => {
  await remember(owner, docPath, { document })
  await queuePatch(owner, edit("local"))
  await queuePatch(owner, transition("approved"), task)
  const remote = { task: { ...task, status: "in_progress" } }
  let writes = 0
  await flushOutbox(store, item => replay(item, async path => path === docPath ? { document } : remote, async () => {
    writes++
    throw { status: 409, error: { code: "document_conflict" } }
  }))
  assert.equal(writes, 1)
  const conflicts = await store.list()
  assert.equal(outboxCountLabel(summarizeOutbox(conflicts, null)), "競合 2件")
  assert.equal(await updateFailedOutbox(conflicts[0], "retry"), false)
  await flushOutbox(store, async () => { writes++; return { ok: true } })
  assert.equal(writes, 1)
  const latest = await latestVersion(conflicts[0], async () => ({ document: { ...document, updated_at: "v2" } }))
  assert.match(latest.text, /Body/)
  assert.match(conflicts[0].body, /local/)
  await rebaseConflict(conflicts[0], latest)
  await rebaseConflict(conflicts[1], await latestVersion(conflicts[1], async () => remote))
  assert.equal(JSON.parse((await store.list())[0].body).document.expected_updated_at, "v2")
  const final = await flushOutbox(store, item => replay(item, async path => path === docPath ? { document: { ...document, updated_at: "v3" } } : remote,
    async () => writes++))
  assert.equal(final.sent, 1)
  assert.equal((await store.list())[0].conflict, true)
})

test("sign-out deletes the owner's snapshots and conflicts, unknown owner clears only views", async () => {
  for (const user of [owner, other]) {
    await remember(user, docPath, { document })
    await queuePatch(user, edit("draft"))
    await markOutboxFailed((await listOutbox(user))[0].id, "conflict")
  }
  await clearOutboxForUser(owner)
  assert.deepEqual(await store.list(), [])
  assert.equal(await readCachedResponse(owner, docPath), undefined)
  assert.ok(await readCachedResponse(other, docPath))
  await clearListSnapshots()
  assert.equal(await readCachedResponse(other, docPath), undefined)
  assert.equal((await listOutbox(other)).length, 1)
})

test("online, foreground, service worker and manual sync use the same drain", async () => {
  const source = (name: string) => readFile(new URL("../../components/common/" + name + ".tsx", import.meta.url), "utf8")
  const screen = await source("OfflineScreen")
  assert.match(screen, /online.*flush/)
  assert.match(screen, /visibilitychange.*flush/)
  assert.match(screen, /RENOTE_OUTBOX_FLUSH.*flushUserOutbox/)
  const bar = await source("OutboxStatusBar")
  assert.match(bar, /flushUserOutbox\(\)[\s\S]*今すぐ同期/)
  assert.match(bar, /loadConflict\(item\)/)
  assert.match(bar, /window.confirm[\s\S]*rebaseConflict\(item, latest\)/)
})

test("quick memo search works on saved pages without storing terms, cursors or another owner's rows", async () => {
  const base = "/api/v1/memos?scope=quick&limit=50"
  const item = { status: "stored", created_at: "2026-12-28T00:00:00Z", memo_text: "特別な記録" }
  await remember(owner, base, { memos: [{...item, id: "1", memo_text: "最新"}] })
  await remember(owner, base + "&cursor=cursor-secret", { memos: [{...item, id: "2"}] })
  await remember(other, base, { memos: [{...item, id: "3"}] })
  await remember(owner, "/api/v1/memos/4", { memo: {...item, id: "4", is_shared: true} })
  await remember(owner, base + "&q=private-term", { memos: [] })
  const result = await readCachedResponse(owner, base, "特別")
  assert.equal(result.data.offline, true)
  assert.deepEqual(result.data.memos.map(m => m.id), ["2"])
  assert.equal(await readCachedResponse(owner, base + "&cursor=cursor-secret"), undefined)
  assert.doesNotMatch(await rawCache(), /cursor-secret|private-term/)
  assert.equal(await readCachedResponse(owner, "/api/v1/journal_entries?summary=counts"), undefined)
})

test("memo POST search updates protection without replacing or extending existing list indexes", async () => {
  const list = "/api/v1/memos"
  const search = list + "/search"
  const first = { id: "1", memo_text: "old private text", status: "stored" }
  await remember(owner, list, { memos: [first] })
  await remember(owner, search, { memos: [
    { id: "1", protection_enabled: true, locked: true, protection_label: "label" },
    { id: "2", status: "stored", memo_text: "unrelated" },
  ], next_cursor: "secret-cursor" }, "POST")
  assert.doesNotMatch(await rawCache(), /old private text|secret-cursor/)
  const cached = await readCachedResponse(owner, list)
  assert.deepEqual(cached.data.memos.map(m => m.id), ["1"])
  assert.equal(cached.data.memos[0].memo_text, "label")
  assert.equal(await readCachedResponse(owner, search), undefined)
  assert.deepEqual(await listOutbox(owner), [])
})

test("a concurrent page preserves the protected label, and a later unlocked read is owner-scoped", async t => {
  let now = Date.now()
  t.mock.method(Date, "now", () => now)
  const path = "/api/v1/memos?scope=quick"
  const old = { id: "7", memo_text: "old private text", status: "stored" }
  await remember(owner, path, { memos: [old] })
  await remember(other, path, { memos: [old] })
  const [, late] = await Promise.all([
    remember(owner, path, { memos: [{ id: "7", locked: true, protection_label: "label" }] }),
    remember(owner, path, { memos: [old] }, "GET", 1),
  ])
  assert.deepEqual(late, [])
  assert.equal((await readViews(owner, "memos")).results[0]?.protection_label, "label")
  assert.equal((await readViews(other, "memos")).results[0]?.memo_text, "old private text")
  // A read in the same millisecond as protection is still ambiguous.
  const unlocked = { memos: [{ ...old, memo_text: "confirmed" }] }
  assert.deepEqual(await remember(owner, path, unlocked), [])
  assert.equal((await readViews(owner, "memos")).results[0]?.protection_label, "label")
  // Advance both the request start and the cache write past the guard.
  now += 1
  await remember(owner, path, unlocked)
  assert.equal((await readViews(owner, "memos")).results[0]?.memo_text, "confirmed")
  await clearOutboxForUser(owner)
  assert.doesNotMatch(await rawCache(), /fixture-a/)
})

test("a persistent quota error still removes the old body before a safe re-fetch", async t => {
  const path = "/api/v1/memos?scope=quick"
  const old = { id: "8", memo_text: "old private text", status: "stored" }
  await remember(owner, path, { memos: [old] })
  const put = t.mock.method(IDBObjectStore.prototype, "put", () => { throw new DOMException("quota", "QuotaExceededError") })
  await assert.rejects(remember(owner, path, { memos: [{ id: "8", locked: true, protection_label: "label" }] }),
    { name: "QuotaExceededError" })
  assert.doesNotMatch(await rawCache(), /old private text/)
  assert.equal(await readCachedResponse(owner, path), undefined)
  put.mock.restore()
  assert.deepEqual(await remember(owner, path, { memos: [old] }, "GET", 1), [])
  assert.doesNotMatch(await rawCache(), /old private text/)
})

for (const method of ["POST", "PATCH", "GET"]) {
  test(`an older memo ${method} cannot restore a single protected body`, async () => {
    const path = "/api/v1/memos"
    const memo = { id: "71", memo_text: "pre-lock text", status: "stored" }
    await remember(owner, path, { memos: [{ id: "71", locked: true, protection_label: "protected" }] })
    const result = await remember(owner, method === "POST" ? path : path + "/71", { memo }, method, 1)
    assert.doesNotMatch(await rawCache(), /pre-lock text/)
    assert.equal((await readViews(owner, "memos")).results[0]?.protection_label, "protected")
    assert.equal(result, null)
  })
}
