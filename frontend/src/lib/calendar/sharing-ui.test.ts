import assert from "node:assert/strict"
import { after, test, type TestContext } from "node:test"
import { createRequire } from "node:module"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const frontend = fileURLToPath(new URL("../../../", import.meta.url))
const req = createRequire(import.meta.url)
const { build, stop } = req("esbuild")
const { Window } = req("happy-dom")
const dir = mkdtempSync(join(tmpdir(), "renote-calendar-sharing-"))
const outfile = join(dir, "fixture.cjs")
after(() => { stop(); rmSync(dir, { recursive: true, force: true }) })

// Render the real components and API builders. Only replace the browser/app boundaries.
const mocks = {
  "next/link": 'import React from "react"; export default props => React.createElement("a", props)',
  "next/navigation": "export const useRouter = () => globalThis.fixture.router",
  "@/lib/supabase/client": "export const createSupabaseBrowserClient = () => globalThis.fixture.supabase",
  "@/lib/api/client": `
    export const apiFetch = (...args) => globalThis.fixture.fetch(...args)
    export class ApiException extends Error {}
    export const apiFetchForOwner = undefined, readFreshBrowserSessionUserId = undefined,
      readPersistedBrowserSessionUserId = undefined, isSessionMismatchError = undefined
  `,
  "@/components/common/ConfirmDialogProvider": "export const useConfirmDialog = () => globalThis.fixture.confirm",
}
await build({
  absWorkingDir: frontend, outfile, platform: "node", format: "cjs", bundle: true,
  stdin: {
    resolveDir: frontend, loader: "tsx",
    contents: `
      export { EditEventPanel } from "./src/components/calendar/EventEditPanel"
      export { CalendarMemos, LabelMemos } from "./src/components/calendar/CalendarMemos"
      export { CalendarSharing } from "./src/components/calendar/CalendarSharing"
      export { CalendarInviteClient } from "./src/components/calendar/CalendarInviteClient"
      export { CalendarLabelSelector } from "./src/components/calendar/CalendarLabelSelector"
      export { SharedEventPanel } from "./src/components/calendar/SharedEventPanel"
    `,
  },
  plugins: [{
    name: "calendar-fixture",
    setup(bundle) {
      bundle.onResolve({ filter: /^(react|react-dom)(\/.*)?$/ }, args => ({ path: req.resolve(args.path), external: true }))
      bundle.onResolve({ filter: /^(next|@)\// }, args => {
        if (Object.hasOwn(mocks, args.path)) return { path: args.path, namespace: "mock" }
      })
      bundle.onLoad({ filter: /.*/, namespace: "mock" }, args => ({ contents: mocks[args.path] }))
    },
  }],
})

const win = new Window({ url: "https://app.example/calendar", width: 375 })
for (const key of ["window", "document", "navigator", "HTMLElement", "Event", "Node", "MouseEvent"]) {
  Object.defineProperty(globalThis, key, { configurable: true, value: key === "window" ? win : win[key] })
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true
after(() => win.happyDOM.close())
const { act, createElement } = req("react")
const { createRoot } = req("react-dom/client")
const { CalendarMemos, LabelMemos, EditEventPanel, CalendarSharing, CalendarInviteClient, CalendarLabelSelector, SharedEventPanel } = req(outfile)

const token = "Ab3C".repeat(6)
const path = `/calendar-list-invites/${token}`
const list = { id: "7", name: "旅行", role: "owner", shared: false, color: "brand", visible: true }
const owner = { id: "1", username: "owner", role: "owner" }
const member = { id: "2", username: "peer", role: "member" }
const replacement = { id: "9", name: "自分の予定", color: "brand", visible: true }

function fixture(t: TestContext, responses = {}, signedIn = true) {
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  const calls: string[] = []
  const confirm = t.mock.fn(async () => true)
  const router = { replace: t.mock.fn() }
  const copy = t.mock.fn(async () => {})
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: copy } })
  globalThis.fixture = {
    confirm, router,
    supabase: { auth: { getSession: async () => ({ data: { session: signedIn ? {} : null } }) } },
    async fetch(url, options) {
      const key = `${options?.method ?? "GET"} ${url}`
      calls.push(key)
      const result = typeof responses[key] === "function" ? responses[key](options) : responses[key]
      if (result instanceof Error) throw result
      assert.ok(result, "Unexpected calendar request")
      return result
    },
  }
  t.after(async () => {
    await act(async () => root.unmount())
    container.remove()
    delete globalThis.fixture
  })
  const button = (name: string) => [...container.querySelectorAll("button")].find(
    el => (el.getAttribute("aria-label") || el.textContent.trim()) === name,
  )
  return {
    calls, confirm, router, copy, button, responses, container,
    text: () => container.textContent,
    link: () => container.querySelector("a")?.getAttribute("href"),
    async render(component, props) {
      await act(async () => root.render(createElement(component, props)))
    },
    async click(name: string) {
      const target = button(name)
      assert.ok(target && !target.disabled, `Expected an enabled button: ${name}`)
      await act(async () => target.click())
    },
  }
}

const members = "GET /api/v1/calendar/lists/7/members"
const invite = "/api/v1/calendar/lists/7/invite"
const remove = "DELETE /api/v1/calendar/lists/7/members/2"

test("owner copies the invite URL and can revoke only an active link", async t => {
  const ui = fixture(t, {
    [members]: { members: [owner] }, ["GET " + invite]: { invite: null },
    ["POST " + invite]: { invite: { token } }, ["DELETE " + invite]: {},
  })
  await ui.render(CalendarSharing, { list })
  assert.match(ui.text(), /1\/2人/)
  assert.ok(!ui.button("招待リンクを無効にする"))
  await ui.click("招待リンクをコピー")
  assert.deepEqual(ui.copy.mock.calls[0].arguments, [win.location.origin + path])
  await ui.click("招待リンクを無効にする")
  assert.equal(ui.calls.at(-1), "DELETE " + invite)
  assert.ok(!ui.button("招待リンクを無効にする"))
  assert.ok(ui.button("招待リンクをコピー"))
})

test("owner sees capacity, can cancel removal, then remove the member", async t => {
  const ui = fixture(t, {
    [members]: { members: [owner, member] }, ["GET " + invite]: { invite: { token } }, [remove]: {},
  })
  const onChange = t.mock.fn()
  await ui.render(CalendarSharing, { list: { ...list, shared: true }, onChange })
  assert.match(ui.text(), /@peer.*2\/2人/)
  assert.ok(ui.button("招待リンクを無効にする"))
  assert.ok(!ui.button("招待リンクをコピー") && !ui.button("退出"))
  ui.confirm.mock.mockImplementationOnce(async () => false)
  await ui.click("メンバーを外す")
  assert.ok(!ui.calls.includes(remove))
  await ui.click("メンバーを外す")
  assert.equal(ui.calls.at(-1), remove)
  assert.equal(onChange.mock.calls[0].arguments[0].shared, false)
  assert.match(ui.text(), /1\/2人/)
  assert.ok(!ui.button("招待リンクを無効にする"))
})

test("member retries a failed load and leaves with a private replacement label", async t => {
  const ui = fixture(t, { [members]: new Error("offline"), [remove]: { replacement_list: replacement } })
  const onLeft = t.mock.fn()
  await ui.render(CalendarSharing, { list: { ...list, role: "member", shared: true }, onLeft })
  assert.match(ui.text(), /共有状況を確認できませんでした/)
  const retry = ui.button("もう一度試す")
  assert.ok(retry?.classList.contains("action-secondary"))
  assert.ok(retry.querySelector('svg[aria-hidden="true"]'))
  const pending = Promise.withResolvers()
  ui.responses[members] = pending.promise
  await ui.click("もう一度試す")
  const skeleton = ui.container.querySelector('[role="status"][aria-busy="true"]')
  assert.ok(skeleton?.querySelector('[aria-hidden="true"]'))
  assert.match(skeleton.textContent, /共有状況を確認しています/)
  await act(async () => pending.resolve({ members: [owner, member] }))
  assert.equal(ui.container.querySelector('[role="status"][aria-busy="true"]'), null)
  assert.match(ui.text(), /@owner.*2\/2人/)
  assert.ok(!ui.button("メンバーを外す") && !ui.button("招待リンクを無効にする") && !ui.button("招待リンクをコピー"))
  await ui.click("退出")
  assert.deepEqual(ui.calls, [members, members, remove])
  assert.deepEqual(onLeft.mock.calls[0].arguments, [{ ...replacement, role: "owner", shared: false }])
})

test("guest login returns to the invite without requesting private data", async t => {
  const ui = fixture(t, {}, false)
  await ui.render(CalendarInviteClient, { token })
  const href = new URL(ui.link(), win.location.origin)
  assert.equal(href.pathname, "/login")
  assert.equal(href.searchParams.get("next"), path)
  assert.deepEqual(ui.calls, [])
})

const preview = { name: list.name, owner_name: owner.username, already_member: false, full: false }
const previewKey = "GET /api/v1" + path
const joinKey = "POST /api/v1" + path + "/join"
test("invite preview requires explicit participation before navigating to the calendar", async t => {
  const ui = fixture(t, { [previewKey]: preview, [joinKey]: { id: list.id } })
  await ui.render(CalendarInviteClient, { token })
  assert.match(ui.text(), /旅行.*@owner/)
  assert.deepEqual(ui.calls, [previewKey])
  await ui.click("参加する")
  assert.deepEqual(ui.calls, [previewKey, joinKey])
  assert.deepEqual(ui.router.replace.mock.calls[0].arguments, ["/calendar"])
})

test("already joined takes priority over a full calendar and never posts again", async t => {
  const ui = fixture(t, { [previewKey]: { ...preview, full: true, already_member: true } })
  await ui.render(CalendarInviteClient, { token })
  assert.match(ui.text(), /カレンダーを開く/)
  assert.equal(ui.link(), "/calendar")
  assert.ok(!ui.button("参加する"))
  assert.deepEqual(ui.calls, [previewKey])
})

test("a third person sees the limit instead of a join button", async t => {
  const ui = fixture(t, { [previewKey]: { ...preview, full: true } })
  await ui.render(CalendarInviteClient, { token })
  assert.match(ui.text(), /無料で共有できるのは2人までです/)
  assert.ok(!ui.button("参加する"))
})

test("a join rejected after preview keeps the user on the invite with a way back", async t => {
  const ui = fixture(t, { [previewKey]: preview, [joinKey]: new Error("無料で共有できるのは2人までです") })
  await ui.render(CalendarInviteClient, { token })
  await ui.click("参加する")
  assert.match(ui.text(), /無料で共有できるのは2人までです/)
  assert.equal(ui.link(), "/calendar")
  assert.equal(ui.router.replace.mock.callCount(), 0)
})

test("expired invite offers a path back without echoing the token", async t => {
  const ui = fixture(t, { [previewKey]: new Error(path) })
  await ui.render(CalendarInviteClient, { token })
  assert.match(ui.text(), /招待を確認できませんでした/)
  assert.ok(!ui.text().includes(token) && !ui.button("参加する"))
  assert.equal(ui.link(), "/calendar")
})

test("label selector hides sharing before SQL rollout and keeps editing owner-only", async t => {
  const ui = fixture(t)
  const peerList = { ...list, id: "8", name: "共同", role: "member", shared: true }
  const legacy = { ...list, id: "9", name: "旧版", role: undefined }
  await ui.render(CalendarLabelSelector, { lists: [list, peerList, legacy], selectedId: list.id })
  await ui.click("予定ラベルを選択")
  assert.equal(ui.button("旅行の共有設定")?.textContent, "共有")
  assert.equal(ui.button("共同の共有設定")?.textContent, "共有中")
  assert.ok(!ui.button("旧版の共有設定"))
  await ui.click("編集")
  assert.ok(ui.button("旅行を編集") && ui.button("旧版を編集"))
  assert.ok(!ui.button("共同を編集"))
})

test("deleting a shared label explains where the member's events go", async t => {
  const ui = fixture(t)
  ui.confirm.mock.mockImplementationOnce(async () => false)
  await ui.render(CalendarLabelSelector, { lists: [{ ...list, shared: true }], selectedId: list.id })
  await ui.click("予定ラベルを選択")
  await ui.click("編集")
  await ui.click("旅行を編集")
  await ui.click("削除")
  const { description } = ui.confirm.mock.calls[0].arguments[0]
  assert.match(description, /共有.*終了/)
  assert.match(description, /メンバー.*本人のラベル/)
  assert.deepEqual(ui.calls, [])
})

test("only event participants can respond or select a proposed time", async t => {
  const ui = fixture(t)
  const start = "2026-12-17T01:00:00Z"
  const event = { start_at: start, end_at: "2026-12-17T02:00:00Z", title: "相談", participants: [], owner }
  const onChooseSlot = t.mock.fn()
  const onRespond = t.mock.fn()
  for (const candidates of [[], [start]]) {
    const props = { event: { ...event, meet_candidates: candidates, participant_response_status: null }, onRespond, onChooseSlot }
    await ui.render(SharedEventPanel, props)
    assert.ok(!ui.button("参加する") && !ui.button("辞退") && !ui.button("この枠で参加"))
    await ui.render(SharedEventPanel, { ...props, event: { ...props.event, participant_response_status: "needs_action" } })
    assert.ok(ui.button("辞退"))
    await ui.click(candidates.length ? "この枠で参加" : "参加する")
  }
  assert.deepEqual(onRespond.mock.calls[0].arguments, ["accepted"])
  assert.deepEqual(onChooseSlot.mock.calls[0].arguments, [start])
})

test("calendar memo controls are author-only and clear on target change or revoked access", async t => {
  const memo = { id: "3", can_edit: true, author: { username: "me" }, memo_text: "確認事項", created_at: "2026-10-01T10:00:00Z" }
  const ui = fixture(t, {
    "GET /api/v1/calendar/lists/7/memos": { memos: [memo, { ...memo, id: "4", can_edit: false, author: { username: "peer" } }] },
    "GET /api/v1/calendar/events/8/memos": Object.assign(new Error(), { status: 404 }),
    "DELETE /api/v1/memos/3": {},
  })
  await ui.render(CalendarMemos, { kind: "lists", id: "7" })
  assert.match(ui.text(), /peer/)
  assert.equal([...ui.container.querySelectorAll("button")].filter(b => b.textContent === "編集").length, 1)
  await ui.click("編集")
  assert.equal(ui.container.querySelector("textarea").value, memo.memo_text)
  await ui.click("キャンセル")
  await ui.click("削除")
  assert.equal(ui.confirm.mock.callCount(), 1)
  assert.ok(ui.calls.includes("DELETE /api/v1/memos/3"))
  await ui.render(CalendarMemos, { kind: "events", id: "8", key: "8" })
  assert.doesNotMatch(ui.text(), /確認事項/)
  assert.ok(!ui.container.querySelector("textarea"))
})

test("only ready native event panels show a memo entry point", async t => {
  const ui = fixture(t, { "GET /api/v1/calendar/events/8/memos": { memos: [] } })
  const event = { id: "8", source: "calendar", owner, participants: [], start_at: "2026-10-01T09:00Z", end_at: "2026-10-01T10:00Z" }
  for (const source of ["calendar", "busy", "holiday", "google_calendar", "task"]) {
    await ui.render(SharedEventPanel, { event: { ...event, source, memos_enabled: source !== "calendar" } })
    assert.ok(!ui.button("予定のメモ"))
  }
  await ui.render(SharedEventPanel, { event: { ...event, memos_enabled: true } })
  await ui.click("予定のメモ")
  assert.ok(ui.container.querySelector("textarea"))
  assert.deepEqual(ui.calls, ["GET /api/v1/calendar/events/8/memos"])
})

test("label memo selection is local and switches the memo list without changing the event label", async t => {
  const lists = [{ ...list, memos_enabled: true }, { ...replacement, memos_enabled: true, shared: true }]
  const ui = fixture(t, {
    "GET /api/v1/calendar/lists/7/memos": { memos: [] },
    "GET /api/v1/calendar/lists/9/memos": { memos: [] },
  })
  await ui.render(LabelMemos, { lists })
  await ui.click("予定ラベルのメモ")
  const select = ui.container.querySelector<HTMLSelectElement>('select[aria-label="メモの予定ラベル"]')!
  assert.equal(select.value, "7")
  await act(async () => {
    select.value = "9"
    select.dispatchEvent(new Event("change", { bubbles: true }))
  })
  assert.deepEqual(ui.calls, ["GET /api/v1/calendar/lists/7/memos", "GET /api/v1/calendar/lists/9/memos"])
  await ui.render(LabelMemos, { lists: [...lists] })
  assert.equal(select.value, "9")
  await ui.render(LabelMemos, { lists: [lists[0]] })
  assert.equal(select.value, "7")
  assert.equal(ui.calls.at(-1), "GET /api/v1/calendar/lists/7/memos")
})

test("the author's edit panel posts an event memo and prepends it without saving the event", async t => {
  const event = { id: "8", source: "calendar", owner, participants: [], can_edit: true, memos_enabled: true }
  const previous = { id: "1", author: member, memo_text: "既存のメモ", created_at: "2026-10-01T09:00:00Z", can_edit: false }
  const added = { ...previous, id: "2", author: owner, memo_text: "新しいメモ", can_edit: true }
  const ui = fixture(t, {
    "GET /api/v1/calendar/events/8/memos": { memos: [previous] },
    "POST /api/v1/calendar/events/8/memos": ({ body }: { body: string }) => ({ memo: { ...added, memo_text: JSON.parse(body).memo.memo_text } }),
  })
  const onSubmit = t.mock.fn()
  await ui.render(EditEventPanel, {
    editingEvent: { event, calendarListId: list.id, title: "旅行", description: "", participants: [], startAt: "", endAt: "" },
    lists: [list], onSubmit,
  })
  await ui.click("予定のメモ")
  const editor = ui.container.querySelector<HTMLTextAreaElement>('textarea[aria-label="メモを入力"]')!
  await act(async () => {
    // Use the native setter to simulate typing past React's value tracker.
    Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value")!.set!.call(editor, added.memo_text)
    editor.dispatchEvent(new Event("input", { bubbles: true }))
  })
  await ui.click("メモを追加")
  assert.deepEqual(ui.calls, ["GET /api/v1/calendar/events/8/memos", "POST /api/v1/calendar/events/8/memos"])
  assert.deepEqual([...ui.container.querySelectorAll("li p")].map(el => el.textContent), [added.memo_text, previous.memo_text])
  assert.equal(editor.value, "")
  assert.equal(onSubmit.mock.callCount(), 0)
})
