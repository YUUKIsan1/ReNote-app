import { confirmMemoInvalidations, invalidateMemos, pendingMemoInvalidations } from "../memos/memo-invalidation.ts"
import { openDb, type OutboxItem } from "./outbox.ts"

export const CACHE_NOTICE = "renote-offline-read"
export type CacheNotice = { resource: string; savedAt: number | null }

export function notifyViewRead(path: string, savedAt: number | null) {
  // Do not include search terms or pagination tokens in the event.
  const detail: CacheNotice = { resource: path.split("?")[0], savedAt }
  window.dispatchEvent(new CustomEvent(CACHE_NOTICE, { detail }))
}

export const viewKinds = ["memos", "tasks", "journal_entries", "documents"] as const
export type Kind = typeof viewKinds[number]
const singular = { memos: "memo", tasks: "task", journal_entries: "journal_entry", documents: "document" }
export type RecordData = Record<string, unknown> & { id: string }
type View = {
  key: string
  userId: string
  kind: Kind
  savedAt: number
  memoInvalidations?: [string, number][]
  record?: RecordData
  ids?: string[]
  detail?: boolean
}

export const MAX_VIEWS = 200
export const MAX_BYTES = 4 * 1024 * 1024
const fields = {
  memos: "memo_text status created_at project_id project_name is_shared can_comment channels owner",
  tasks: "title status status_option delegation_type revision_count board_position time_budget_minutes created_at scheduled_at approved_at project_id project_name labels description objective expected_output checklist sections status_events output_markdown ai_plan",
  journal_entries: "title body mode entry_date created_at updated_at",
  documents: "title document_type document_kind post_format content_format excerpt body updated_at generated_at publication_status published_at closed_at ship_on tags project source_task external_source external_id slide_url",
}

// Nested API objects (e.g. a status option) must not introduce session fields.
function renderData(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(renderData)
  if (!value || typeof value !== "object") return value
  return Object.fromEntries(Object.entries(value)
    .filter(([name]) => !/token|authorization|cookie|ciphertext|memo_text/i.test(name))
    .map(([name, field]) => [name, renderData(field)]))
}

// Pick only renderable fields. In particular, never copy auth, suggestion or source memo payloads.
export function safeRecord(kind: Kind, input: RecordData): RecordData | null {
  const id = String(input.id)
  if (input.content_format === "sheet") return null
  if (input.protection_enabled || input.locked) {
    const locked = { id, protection_enabled: true, locked: true }
    return kind === "documents" ? { ...locked, title: input.title } :
      { ...locked, protection_label: input.protection_label }
  }
  const row: RecordData = { id }
  for (const field of fields[kind].split(" ")) {
    if (Object.hasOwn(input, field)) row[field] = renderData(input[field])
  }
  return row
}

export function matchView(path: string) {
  if (path === "/api/v1/memos/search") return { kind: "memos" as const, id: undefined, action: "search" }
  const match = /^\/api\/v1\/(memos|tasks|journal_entries|documents)(?:\/(\d+)(?:\/(transition|protection))?)?(?:\?.*)?$/.exec(path)
  if (!match || path.includes("summary=dates") || path.includes("summary=counts")) return null
  return { kind: match[1] as Kind, id: match[2], action: match[3] }
}

function rowKey(owner: string, kind: Kind, id: string) {
  return `${owner}:view:${kind}:${id}`
}

// Shared read/write transaction: protection invalidation, queue changes and eviction are atomic.
type Stores = { views: IDBObjectStore; queue: IDBObjectStore; rows: View[]; items: OutboxItem[] }
async function transaction<T>(owner: string, mode: IDBTransactionMode, run: (stores: Stores) => T): Promise<T> {
  const db = await openDb()
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(["snapshots", "outbox"], mode)
      const views = tx.objectStore("snapshots")
      const queue = tx.objectStore("outbox")
      const rows = views.index("by_user").getAll(owner)
      const items = queue.index("by_user").getAll(owner)
      let result: T
      items.onsuccess = () => {
        try {
          result = run({ views, queue, rows: rows.result, items: items.result })
        } catch (error) {
          tx.abort()
          reject(error)
        }
      }
      tx.oncomplete = () => resolve(result)
      tx.onabort = () => reject(tx.error)
    })
  } finally {
    db.close()
  }
}

let stopped = false
export function stopOfflineWrites() { stopped = true }

function queryKey(owner: string, kind: Kind, path: string) {
  // No free-text searches or cursor tokens in keys.
  const params = new URLSearchParams(path.split("?")[1])
  const filters = new URLSearchParams()
  for (const [key, value] of params) {
    if (!/^(date|from|to|mode|status|project_id|limit|type|document_kind|closed|ship_on|today|incomplete|preview|preview_period|preview_sources\[\]|selected_task_ids\[\]|delegation_type)$/.test(key)
        || !/^[a-z0-9_-]{1,32}$/.test(value)) return
    filters.append(key, value)
  }
  filters.sort()
  return rowKey(owner, kind, "list:" + filters)
}

// This owner-scoped metadata contains only IDs and observation times. It is
// cleared with the owner's snapshots, but is independent of label/body eviction.
function memoGuards(owner: string, rows: View[]) {
  const guards = new Map(rows.find(row => row.memoInvalidations)?.memoInvalidations)
  for (const [id, at] of pendingMemoInvalidations(owner) ?? []) {
    guards.set(id, Math.max(guards.get(id) ?? 0, at))
  }
  return guards
}

function saveGuards(owner: string, views: IDBObjectStore, guards: Map<string, number>) {
  // Bound metadata too. For older IDs, conservatively reject responses started
  // before the newest discarded invalidation. Cached unrelated rows are untouched.
  const entries = [...guards].sort((a, b) => b[1] - a[1])
  const recent = entries.slice(0, MAX_VIEWS)
  if (entries.length > MAX_VIEWS) recent.push(["*", entries[MAX_VIEWS][1]])
  views.put({ key: rowKey(owner, "memos", "invalidations"), userId: owner,
    kind: "memos", savedAt: Date.now(), memoInvalidations: recent } satisfies View)
}

function invalidated(guards: Map<string, number>, id: string, started: number) {
  return Math.max(guards.get(id) ?? -1, guards.get("*") ?? -1) >= started
}

export async function remember(owner: string, path: string, data: unknown, method = "GET", started = Date.now()) {
  const target = matchView(path)
  if (!target || stopped) return
  const { kind, id, action } = target
  // Search uses POST for privacy. It reads existing rows and must never create
  // an index for the query or prepend its results to another cached list.
  const read = method === "GET" || action === "search"
  const payload = data as Record<string, unknown> | undefined
  const list = payload?.[kind]
  const one = payload?.[singular[kind]]
  const records = (Array.isArray(list) ? list : one ? [one] : []) as RecordData[]
  const remove = method === "DELETE" || action === "protection"
  if (!remove && !Array.isArray(list) && !one) return
  const revoked = kind === "memos" ? records.filter(r => r.locked || r.protection_enabled).map(r => String(r.id)) : []
  if (kind === "memos" && remove && id) revoked.push(id)
  invalidateMemos(owner, revoked)
  const pending = kind === "memos" ? pendingMemoInvalidations(owner) : undefined
  const purgePlaintext = ({ views, rows }: Pick<Stores, "views" | "rows">) => {
    if (!pending || stopped) return
    for (const row of rows) {
      if (row.kind === "memos" && row.record && !row.record.locked && pending.has(row.record.id)) {
        views.delete(row.key)
      }
    }
  }
  const persistInvalidations = (stores: Pick<Stores, "views" | "rows">) => {
    const guards = memoGuards(owner, stores.rows)
    if (pending) {
      purgePlaintext(stores)
      saveGuards(owner, stores.views, guards)
    }
    return guards
  }
  const staleMemos = new Set<string>()
  await transaction(owner, "readwrite", ({ views, queue, rows, items }) => {
    if (stopped) return
    const now = Date.now()
    const map = new Map(rows.map(v => [v.key, v]))
    const save = (view: View) => { map.set(view.key, view); views.put(view) }
    const forget = (key: string) => { map.delete(key); views.delete(key) }
    const redact = (targetId: string) => {
      forget(rowKey(owner, kind, targetId))
      if (kind === "documents" && (action === "protection" || method === "GET")) {
        for (const item of items) if (item.path === "/api/v1/documents/" + targetId) queue.delete(item.id)
        for (const storage of ["localStorage", "sessionStorage"] as const) {
          try { window[storage].removeItem("renote:doc-draft:" + targetId) } catch { /* Storage unavailable. */ }
        }
      }
    }
    if (remove && id) {
      redact(id)
      // A GET started before protection/deletion must not restore the old plaintext.
      save({ key: rowKey(owner, kind, id), kind, userId: owner, savedAt: now })
    }
    const ids: string[] = []
    const guards = kind === "memos" ? persistInvalidations({ views, rows }) : undefined
    for (const raw of records) {
      const record = safeRecord(kind, raw)
      const key = rowKey(owner, kind, String(raw.id))
      const old = map.get(key)
      // A timeline PATCH acknowledges only the deadline. Never create a partial
      // detail, revive a deleted task, or overwrite a different project's data.
      if (kind === "tasks" && method === "PATCH" && !action && !Object.hasOwn(raw, "title")) {
        if (id === raw.id && old?.record && !old.record.locked &&
            typeof raw.project_id === "string" && raw.project_id === old.record.project_id &&
            (typeof raw.scheduled_at === "string" || raw.scheduled_at === null)) {
          save({ ...old, savedAt: now, record: { ...old.record, scheduled_at: raw.scheduled_at } })
        }
        continue
      }
      // A write can succeed before protection and return afterwards. Its body
      // is just as stale as a delayed read, even though the write succeeded.
      if (guards && !record?.locked && (invalidated(guards, String(raw.id), started) ||
          (old && old.savedAt >= started && (!old.record || old.record.locked)))) {
        staleMemos.add(String(raw.id))
        if (old?.record) ids.push(old.record.id)
        continue
      }
      if (old && old.savedAt > started && read && record && !record.locked) {
        if (old.record) ids.push(old.record.id)
        continue
      }
      if (!record || record.locked) redact(String(raw.id))
      if (!record) {
        save({ key, kind, userId: owner, savedAt: now })
        continue
      }
      ids.push(record.id)
      const detail = !Array.isArray(list) || (!!old?.detail && !old.record?.locked)
      // A listing may have a shortened excerpt but must never replace a full opened body.
      const value = Array.isArray(list) && old?.detail && !record.locked && !old.record?.locked
        ? { ...old.record, ...record } : record
      save({ key, userId: owner, kind, record: value, savedAt: now, detail })
    }
    if (Array.isArray(list) && action !== "search") {
      const key = queryKey(owner, kind, path)
      if (key && (map.get(key)?.savedAt ?? 0) <= started) save({ key, userId: owner, kind, savedAt: now, ids: ids.slice(0, MAX_VIEWS) })
    }
    if (method === "POST" && !id && !action && ids.length) {
      for (const view of rows) {
        if (view.kind !== kind || !view.ids) continue
        const params = new URLSearchParams(view.key.split("list:")[1])
        if ([...params.keys()].every(k => ["limit", "date", "mode", "from", "to"].includes(k))) {
          save({ ...view, ids: [...new Set([...ids, ...view.ids])].slice(0, MAX_VIEWS) })
        }
      }
    }
    let size = 0
    let count = 0
    for (const view of [...map.values()].sort((a,b) => b.savedAt - a.savedAt)) {
      if (view.memoInvalidations) continue
      const bytes = new TextEncoder().encode(JSON.stringify(view)).length
      if (!view.kind || count >= MAX_VIEWS || size + bytes > MAX_BYTES) forget(view.key)
      else { size += bytes; count++ }
    }
  }).catch(async error => {
    if (kind !== "memos") throw error
    // A failed label put rolls back its delete. Retry only the invalidation,
    // retaining the in-memory guard if even that transaction cannot commit.
    await transaction(owner, pending ? "readwrite" : "readonly", stores => {
      if (stopped) return
      const guards = persistInvalidations(stores)
      for (const row of records) {
        if (!row.locked && !row.protection_enabled && invalidated(guards, String(row.id), started)) {
          staleMemos.add(String(row.id))
        }
      }
    }).catch(async retryError => {
      // Even the small guard may exceed quota. A delete-only transaction can
      // still remove old bodies. Keep pending IDs until a later write succeeds.
      if (pending) await transaction(owner, "readwrite", purgePlaintext)
      throw retryError
    })
  })
  if (pending) confirmMemoInvalidations(owner, pending)
  // undefined preserves the original response. A null single memo explicitly
  // withholds the body without turning a successful mutation into a retry.
  if (staleMemos.size) return Array.isArray(list) ? records.filter(row => !staleMemos.has(String(row.id))) : null
}

function overlay(record: RecordData, kind: Kind, items: OutboxItem[]): RecordData {
  const pending = items.find(i => i.method === "PATCH" && i.path === "/api/v1/" + kind + "/" + record.id + (kind === "tasks" ? "/transition" : ""))
  if (!pending || record.locked) return record
  const body = JSON.parse(pending.body)
  return kind === "documents"
    ? { ...record, ...body.document, body: body.document.excerpt, offline_pending: true }
    : { ...record, ...body, status_option: null, offline_pending: true }
}

export function queuedCreation(item: Pick<OutboxItem, "idempotencyKey" | "createdAt" | "body">, kind: Kind): RecordData {
  const input = JSON.parse(item.body)[singular[kind]]
  const created = new Date(item.createdAt).toISOString()
  return { labels: [], status: kind === "memos" ? "stored" : "pending", ...input, id: "pending-" + item.idempotencyKey,
    created_at: created, updated_at: created, offline_pending: true }
}

export async function readViews(owner: string, kind: Kind, path?: string) {
  return transaction(owner, "readonly", ({ rows, items }) => {
    const target = path && matchView(path)
    const guards = kind === "memos" ? memoGuards(owner, rows) : undefined
    const all = rows.filter(r => r.kind === kind && r.record &&
      (r.record.locked || (guards?.get(r.record.id) ?? -1) < r.savedAt)).sort((a,b) => b.savedAt - a.savedAt)
    const index = path ? rows.find(r => r.key === queryKey(owner, kind, path)) : undefined
    const id = target && target.id
    const query = new URLSearchParams(path?.split("?")[1])
    if (path && !id && !index && [...query.keys()].some(k => !["limit", "date", "mode", "from", "to"].includes(k))) {
      return { results: [], savedAt: 0 }
    }
    const selected = id ? all.filter(r => r.record?.id === id && (r.detail || kind !== "documents"))
      : index?.ids ? index.ids.flatMap(i => all.filter(r => r.record?.id === i)) : all
    const visible = selected.map(r => overlay(r.record!, kind, items))
    const pending = id ? [] : items.filter(i => i.path === "/api/v1/" + kind && i.method === "POST")
      .map(i => queuedCreation(i, kind)).reverse()
    const results = [...pending, ...visible].filter(r => {
      // A cached list holds IDs. A newer read or a queued change can move a row out of its filters.
      if (kind === "tasks" && !id) {
        return ["project_id", "status", "delegation_type"].every(key =>
          !query.has(key) || String(r[key] ?? "") === query.get(key))
      }
      if (kind !== "journal_entries" && !r.offline_pending) return true
      const date = String(r.entry_date)
      return (!query.has("date") || date === query.get("date")) && (!query.has("from") || date >= query.get("from")!)
        && (!query.has("to") || date <= query.get("to")!) && ["mode", "status", "project_id"].every(k => !query.has(k) || String(r[k]) === query.get(k))
    })
    return { results, savedAt: index?.savedAt ?? (results.length ? selected[0]?.savedAt : 0) ?? 0 }
  })
}

export async function readCachedResponse(owner: string, path: string, memoQuery?: string) {
  const target = matchView(path)
  if (!target || target.action === "search") return
  const { kind, id } = target
  const params = new URLSearchParams(path.split("?")[1])
  const quick = kind === "memos" && !id && params.get("scope") === "quick"
  // Cursor strings and free text are deliberately never persisted. Offline search
  // spans all saved pages for this owner, not just the most recent list index.
  if (quick && params.has("cursor")) return
  const { results, savedAt } = await readViews(owner, kind, quick ? undefined : path)
  if (!results.length && (id || !savedAt)) return
  const data = results.map(r => {
    if (r.locked && kind === "memos") return { ...r, status: "stored", memo_text: r.protection_label, ai_suggestion: null }
    if (r.locked) return { ...r, body: "", excerpt: "" }
    return r
  })
  if (quick) {
    const needle = memoQuery?.trim().toLowerCase()
    const memos = data.filter((r: RecordData) => r.status === "stored" && !r.is_shared &&
      (!needle || String(r.memo_text ?? "").toLowerCase().includes(needle)))
      .sort((a: RecordData, b: RecordData) => Date.parse(String(b.created_at)) - Date.parse(String(a.created_at)))
    return { savedAt, data: { memos, offline: true, next_cursor: null } }
  }
  return { savedAt, data: id ? { [singular[kind]]: data[0] } : { [kind]: data } }
}

type Patch = Pick<OutboxItem, "path" | "method" | "body" | "idempotencyKey">
export async function queuePatch(owner: string, item: Patch, before?: { status: string; status_option?: { id: string } | null }) {
  const target = matchView(item.path)
  if (!target?.id || item.method !== "PATCH" || item.path.includes("?")) throw new Error("変更を保存できません")
  const { kind, id } = target
  const patch = JSON.parse(item.body)
  await transaction(owner, "readwrite", ({ queue, rows, items }) => {
    const old = items.find(i => i.path === item.path)
    const row = rows.find(r => r.key === rowKey(owner, kind, id))?.record
    if (stopped || old?.failedAt) throw new Error("送信待ちの変更を確認してください")
    if (kind === "documents" && !target.action) {
      if (!row || row.locked || row.protection_enabled || row.content_format === "sheet" || !patch.document?.expected_updated_at ||
          patch.document.protection_enabled || patch.document.content_format === "sheet") {
        throw new Error("このドキュメントはオフラインで保存できません")
      }
      const previous = old && JSON.parse(old.body).document
      if (previous) patch.document = { ...previous, ...patch.document, expected_updated_at: previous.expected_updated_at }
    } else if (kind === "tasks" && target.action === "transition") {
      if (!before?.status || !patch.status) throw new Error("変更前の状態を確認できません")
      if (old && patch.scheduled_at === undefined) patch.scheduled_at = JSON.parse(old.body).scheduled_at
    } else throw new Error("この変更はオフラインで保存できません")
    // Keep insertion order and the original base. A late acknowledgement cannot
    // remove a replacement with a different key.
    const next = {
      userId: owner, method: "PATCH", path: item.path, idempotencyKey: item.idempotencyKey,
      createdAt: old?.createdAt ?? Date.now(), body: JSON.stringify(patch),
      previousStatus: old?.previousStatus ?? before?.status,
      previousOption: old ? old.previousOption : before?.status_option?.id ?? null,
    }
    if (old) queue.put({ ...next, id: old.id })
    else queue.add(next)
  })
}

export type ServerVersion = { text: string; updatedAt?: string; status?: string; option?: string | null }
export async function rebaseConflict(item: OutboxItem, version: ServerVersion) {
  await transaction(item.userId, "readwrite", ({ items, queue }) => {
    const current = items.find(i => i.id === item.id)
    if (stopped || !current?.conflict || current.idempotencyKey !== item.idempotencyKey) throw new Error("変更を読み直してください")
    const body = JSON.parse(item.body)
    if (body.document && version.updatedAt) body.document.expected_updated_at = version.updatedAt
    else if (!body.status || !version.status) throw new Error("最新の状態が必要です")
    queue.put({ ...current, body: JSON.stringify(body), previousStatus: version.status, previousOption: version.option,
      idempotencyKey: crypto.randomUUID(), failedAt: undefined, lastError: undefined, conflict: false })
  })
}
