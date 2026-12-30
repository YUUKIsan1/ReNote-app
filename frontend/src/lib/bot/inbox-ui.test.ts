import assert from "node:assert/strict"
import { after, test, type TestContext } from "node:test"
import { createRequire } from "node:module"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import type { BotInboxItem } from "./inbox.ts"
const frontend = fileURLToPath(new URL("../../../", import.meta.url)), req = createRequire(join(frontend, "package.json"))
const { build, stop } = req("esbuild"), { Window } = req("happy-dom"), dir = mkdtempSync(join(tmpdir(), "renote-inbox-ui-"))
await build({ absWorkingDir: frontend, outfile: join(dir, "fixture.cjs"), bundle: true, platform: "node", format: "cjs", logLevel: "silent",
  stdin: { contents: `export{act,createElement}from'react';export{createRoot}from'react-dom/client';export{BotInboxSection}from'./src/components/dashboard/BotInboxSection';export{ApiException}from'@/lib/api/client';`, resolveDir: frontend, loader: "tsx" },
  plugins: [{ name: "inbox-boundaries", setup(b) {
    b.onResolve({ filter: /^(?:react|react-dom)(?:\/.*)?$/ }, a => ({ path: req.resolve(a.path), external: true }))
    b.onResolve({ filter: /^(next\/link|@\/lib\/api\/client)$/ }, a => ({ path: a.path, namespace: "fixture" }))
    b.onLoad({ filter: /.*/, namespace: "fixture" }, a => ({ loader: "js", resolveDir: frontend, contents: a.path === "next/link"
      ? `import React from'react';export default function Link({children,prefetch,...p}){return React.createElement('a',p,children)}`
      : `export class ApiException extends Error{constructor(status,error){super(error.message);this.status=status;this.error=error}};export const readBrowserSessionUserId=async()=>globalThis.__inboxFixture.owner;export const apiFetchForOwner=(...args)=>globalThis.__inboxFixture.api(...args);` }))
  } }],
})
const win = new Window({ url: "https://app.example/dashboard" })
for (const name of ["window", "document", "navigator", "Node", "Element", "HTMLElement", "Event", "MouseEvent"])
  Object.defineProperty(globalThis, name, { configurable: true, value: name === "window" ? win : win[name] })
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const { act, createElement, createRoot, BotInboxSection, ApiException } = createRequire(import.meta.url)(join(dir, "fixture.cjs"))
after(() => { stop(); win.happyDOM.close(); rmSync(dir, { recursive: true, force: true }) })
const item = (n: number): BotInboxItem => ({ id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  source_kind: "task", source_id: String(n), source_href: `/tasks/${n}`, source_title: `対象 ${n}`, result_href: `/documents/${n}`,
  result_title: `結果 ${n}`, completed_at: new Date(Date.UTC(2026, 11, 3, 0, -n)).toISOString(), bot_name: "QA Bot",
  task: { status: "pending", version: "1:2026-12-03T00:00:00.000000Z" } })
async function fixture(t: TestContext, count = 25, unavailable = false, check?: BotInboxItem["draft_check"], now?: number) {
  t.mock.timers.enable(now ? { apis: ["setTimeout", "Date"], now } : { apis: ["setTimeout"] })
  const calls: { path: string; owner: string; init?: RequestInit }[] = [], rows = Array.from({ length: count }, (_, i) => item(i + 1))
  if (check) rows[0].draft_check = check
  if (check && count > 1) rows[1].draft_check = {state:"pending",items:{}}
  if (unavailable) Object.assign(rows[0], {result_href: null, result_title: null, task: null})
  const f = { owner: "owner-a", replyDay: undefined as string | undefined, moved: unavailable, failNext: false, failPost: false,
    async api(path: string, owner: string, init?: RequestInit) {
      assert.equal(owner, "owner-a"); calls.push({ path, owner, init })
      if (f.owner !== owner) throw new Error("session mismatch")
      if (init?.method === "POST") {
        if (f.failPost) throw new ApiException(503, { code: "unavailable", message: "fixture unavailable" })
        return { review: { request_id: path.split("/").at(-2), decision: JSON.parse(String(init.body)).decision, replayed: false, task_update: f.moved ? "skipped" : "approved",
          reply: f.replyDay ? { request_mode: "deadline", usage_limited: true, usage_day: f.replyDay } : null } }
      }
      const next = new URL(path, "https://worker.example").searchParams.has("cursor")
      if (next && f.failNext) { f.failNext = false; throw new Error("fixture offline") }
      return { items: next ? rows.slice(20) : rows.slice(0, 20), count, limit: 20, next_cursor: next || count <= 20 ? null : "next-page" }
    } }
  Object.assign(globalThis, { __inboxFixture: f })
  const container = win.document.createElement("div"); win.document.body.append(container)
  const root = createRoot(container)
  await act(async () => root.render(createElement(BotInboxSection)))
  const click = async (label: string) => {
    const button = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
    assert.ok(button, `Missing ${label}`); await act(async () => button.click())
  }
  let mounted = true
  const close = async () => { if (!mounted) return; mounted = false; await act(async () => root.unmount()); container.remove() }
  t.after(close)
  return { state: f, container, rows, calls, close, click, posts: () => calls.filter(c => c.init?.method === "POST"),
    accept: (n: number) => click(`OK：結果 ${n}`), undo: (n: number) => click(`元に戻す：結果 ${n}`),
    tick: async (ms: number) => act(async () => t.mock.timers.tick(ms)),
    event: async (name: string) => act(async () => win.dispatchEvent(new win.Event(name))),
    visibility: async (state: string) => { Object.defineProperty(win.document, "visibilityState", { configurable: true, value: state }); await act(async () => win.document.dispatchEvent(new win.Event("visibilitychange"))) },
    more: async () => { const button = [...container.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent?.startsWith("ほか ")); assert.ok(button); await act(async () => button.click()) },
  }
}
test("OK waits five seconds and undo prevents later lifecycle sends", async t => {
  const f = await fixture(t); await f.accept(1)
  assert.match(f.container.textContent!, /保存待ち/); assert.equal(f.posts().length, 0)
  await f.tick(4999); assert.equal(f.posts().length, 0)
  await f.undo(1); await f.tick(5001); await f.event("pagehide"); await f.close()
  assert.equal(f.posts().length, 0)
})
for (const event of ["pagehide", "hidden", "unmount"]) test(`${event} sends one owner-bound keepalive OK and cannot send twice`, async t => {
  const f = await fixture(t); await f.accept(1)
  if (event === "hidden") await f.visibility("hidden")
  else if (event === "unmount") await f.close()
  else await f.event("pagehide")
  await f.event("pagehide"); await f.tick(6000); await f.close()
  assert.equal(f.posts().length, 1)
  const call = f.posts()[0], body = JSON.parse(String(call.init?.body))
  assert.equal(call.init?.keepalive, true); assert.equal(call.owner, "owner-a")
  assert.equal(body.decision, "accepted"); assert.equal(body.expected_task_version, f.rows[0].task?.version)
  assert.match(body.client_operation_id, /^[0-9a-f-]{36}$/)
})
test("consecutive OKs retain individual undo actions and visible does not flush", async t => {
  const f = await fixture(t); await f.accept(1); await f.accept(2)
  assert.ok(f.container.querySelector('[aria-label="元に戻す：結果 1"]')); assert.ok(f.container.querySelector('[aria-label="元に戻す：結果 2"]'))
  await f.visibility("visible"); assert.equal(f.posts().length, 0)
  await f.undo(1); await f.visibility("hidden")
  assert.equal(f.posts().length, 1); assert.ok(f.posts()[0].path.includes(f.rows[1].id))
})
test("受け取り成功は4秒間だけステータスとして通知する", async t => {
  const f = await fixture(t, 1)
  await f.accept(1)
  await f.tick(5000)
  assert.match(f.container.querySelector('[role="status"]')?.textContent ?? "", /受け取りました/)
  await f.tick(4000)
  assert.equal(f.container.querySelector('[role="status"]'), null)
})

test("timer sends once; failure restores the card without replaying POST", async t => {
  const f = await fixture(t); f.state.failPost = true; await f.accept(1); await f.tick(5000)
  assert.equal(f.posts().length, 1); assert.ok(f.container.querySelector('[aria-label="OK：結果 1"]'))
  assert.match(f.container.querySelector('[role="alert"]')?.textContent ?? "", /保存できませんでした/)
  await f.event("pagehide"); assert.equal(f.posts().length, 1)
})
test("more expands five at a time and fetches beyond twenty", async t => {
  const f = await fixture(t)
  assert.equal(f.container.querySelectorAll('button[aria-label^="OK："]').length, 5)
  for (let i = 0; i < 4; i++) await f.more()
  assert.equal(f.container.querySelectorAll('button[aria-label^="OK："]').length, 25)
  assert.equal(f.calls.filter(c => c.path.includes("cursor=")).length, 1)
})
test("hiding twenty cards keeps the section and access to remaining results", async t => {
  const f = await fixture(t)
  for (let i = 1; i <= 20; i++) await f.accept(i)
  assert.ok(f.container.querySelector('section[aria-label="朝の受け取り"]'))
  await f.more(); assert.ok(f.container.querySelector('[aria-label="OK：結果 21"]')); assert.equal(f.posts().length, 0)
})
test("a failed next page preserves cards and the retry action", async t => {
  const f = await fixture(t)
  for (let i = 0; i < 3; i++) await f.more()
  f.state.failNext = true; await f.more()
  assert.ok(f.container.querySelector('[aria-label="OK：結果 1"]')); assert.match(f.container.textContent!, /取得できませんでした/)
  await f.more(); assert.ok(f.container.querySelector('[aria-label="OK：結果 25"]'))
})

test("redo chips add once, reject overflow without changing the note and only send on submit", async t => {
  const f = await fixture(t, 1)
  async function tap(label: string) {
    const button = [...f.container.querySelectorAll("button")].find(b => b.textContent === label)
    assert.ok(button, label)
    await act(async () => button.click())
  }
  await tap("やり直し")
  const note = f.container.querySelector("textarea")!
  const enter = async (value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value")!.set!.call(note, value)
    note.dispatchEvent(new win.Event("input", { bubbles: true }))
  })
  await enter("あ".repeat(500))
  await tap("もっと短く")
  assert.equal(note.value, "あ".repeat(500))
  assert.match(f.container.querySelector('[role="alert"]')?.textContent ?? "", /500文字/)
  await enter("短く\n参考資料：[旧稿](/docu")
  assert.match(f.container.querySelector('[role="alert"]')?.textContent ?? "", /参照条件を文章で/)
  await tap("やり直しを送る")
  assert.equal(f.posts().length, 0)
  await enter("手入力")
  await tap("もっと短く")
  await tap("もっと短く")
  await tap("冒頭を強く")
  assert.equal(note.value, "手入力、もっと短く、冒頭を強く")
  assert.equal(f.container.querySelector('[role="alert"]'), null)
  assert.equal(f.posts().length, 0)
  await tap("やり直しを送る")
  assert.equal(f.posts().length, 1)
  assert.equal(JSON.parse(String(f.posts()[0].init?.body)).note, "手入力、もっと短く、冒頭を強く")
})

test("OK records only receipt when the result moved after display", async t => {
  const f = await fixture(t, 1)
  await f.accept(1)
  f.state.moved = true
  await f.tick(5000)
  assert.equal(JSON.parse(String(f.posts()[0].init?.body)).expected_task_version, f.rows[0].task?.version)
  assert.match(f.container.textContent!, /受け取りました。タスクは開いて確認/)
  assert.doesNotMatch(f.container.textContent!, /承認済み/)
})

test("an unavailable draft offers receipt only and never sends a task version", async t => {
  const f = await fixture(t, 1, true)
  assert.match(f.container.textContent!, /受け取りのみ/)
  assert.ok(!f.container.querySelector("a"))
  await f.click("OK：結果")
  await f.tick(5000)
  assert.equal("expected_task_version" in JSON.parse(String(f.posts()[0].init?.body)), false)
  assert.doesNotMatch(f.container.textContent!, /承認済み/)
})

test("点検の理由を開いてから注意点をやり直しの入力欄で編集できる", async t => {
  const f = await fixture(t, 1, false, { state: "done", items: { heading: "attention", length: "ok", style: "unchecked" } })
  const tap = async (label: string) => {
    const button = [...f.container.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent?.includes(label))
    assert.ok(button, label)
    await act(async () => button.click())
  }
  await tap("注意あり")
  assert.match(f.container.textContent!, /見出し/)
  assert.match(f.container.textContent!, /未点検/)
  await tap("やり直し")
  const text = win.document.querySelector("textarea")!
  assert.match(text.value, /見出し/)
  assert.doesNotMatch(text.value, /文字数|文体/)
  assert.equal(text.readOnly, false)
  assert.equal(f.posts().length, 0)
  await act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value")!.set!.call(text, "見出しだけ修正")
    text.dispatchEvent(new win.Event("input", { bubbles: true }))
  })
  await tap("やり直しを送る")
  assert.equal(f.posts().length, 1)
  assert.equal(f.posts()[0].path, `/api/v1/bot/requests/${f.rows[0].id}/review`)
  const saved = JSON.parse(String(f.posts()[0].init?.body))
  assert.deepEqual(saved, { decision: "redo", note: "見出しだけ修正", client_operation_id: saved.client_operation_id })
})
for (const [state, label] of [["pending", "点検中"], ["failed", "点検できませんでした"], ["done", "点検項目なし"]] as const) {
  test(`下書きの${label}をOKと区別する`, async t => {
    const f = await fixture(t, 1, false, { state, items: {} })
    assert.ok(f.container.textContent?.includes(label))
    assert.doesNotMatch(f.container.textContent!, /点検 OK/)
  })
}

test("下書きの点検中は利用者の操作で最新の結果を取得できる", async t => {
  const f = await fixture(t, 1, false, { state: "pending", items: {} })
  const button = [...f.container.querySelectorAll("button")].find(b => b.textContent === "点検結果を更新")
  assert.ok(button)
  f.rows[0].draft_check = { state: "done", items: { list: "ok" } }
  await act(async () => button.click())
  assert.match(f.container.textContent!, /点検 OK/)
  assert.doesNotMatch(f.container.textContent!, /点検中/)
  assert.equal(f.posts().length, 0)
})

for (const outcome of ["protected", "updated", "offline"]) test(`点検の再取得中と旧結果の失効後に注意点を転送しない ${outcome}`, async t => {
  const f = await fixture(t, 2, false, { state: "done", items: { heading: "attention" } })
  const button = (label: string) => [...f.container.querySelectorAll("button")].find(b => b.textContent?.includes(label))!
  await act(async () => button("注意あり").click())
  assert.match(f.container.textContent!, /見出し/)
  await act(async () => button("注意あり").click())
  assert.equal(f.container.querySelector('[aria-expanded="true"]'), null)
  await act(async () => button("やり直し").click())
  assert.match(f.container.querySelector("textarea")!.value,/見出し/)
  const original = f.state.api.bind(f.state)
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  f.state.api = async (...args) => {
    await held
    if (outcome === "offline") throw Error("offline")
    return original(...args)
  }
  await act(async () => button("点検結果を更新").click())
  const hidden = () => {
    assert.doesNotMatch(f.container.textContent!,/結果 1|見出し|注意あり/)
    assert.equal(f.container.querySelector("textarea"),null)
    assert.equal(f.posts().length,0)
  }
  await act(async () => button("やり直し")?.click())
  hidden()
  f.rows[0] = { ...f.rows[0], result_title:outcome==="updated"?"別の版":null,
    result_href:outcome==="updated"?"/documents/2":null, draft_check:undefined }
  await act(async () => release())
  hidden()
  assert.ok(f.container.querySelector('button[aria-label^="OK："]'))
  if (outcome==="offline") assert.match(f.container.textContent!, /更新できません/)
})

test("保護後は受け取りの取り消しボタンにも旧題名を残さない",async t=>{
  const f=await fixture(t,2,false,{state:"done",items:{heading:"attention"}})
  await f.accept(1)
  f.rows[0]={...f.rows[0],result_title:null,result_href:null,draft_check:undefined}
  const refresh=[...f.container.querySelectorAll("button")].find(b=>b.textContent==="点検結果を更新")!
  await act(async()=>refresh.click())
  assert.doesNotMatch(f.container.innerHTML,/結果 1/)
  await f.click("元に戻す：結果")
  assert.equal(f.posts().length,0)
})

const midnight = Date.parse("2026-12-30T15:00:00Z")
for (const change of ["midnight", "resume", "late", "empty"]) test("daily usage notice draft " + change, async t => {
  const f = await fixture(t, 1, false, {
    state: "done", items: change === "empty" ? {} : { heading: "attention" },
    usage_limited: true, usage_day: "2026-12-30",
  }, change === "late" ? midnight : midnight - 1000)
  const button = [...f.container.querySelectorAll("button")].find(b => b.textContent?.includes("注意あり"))
  if (change !== "empty") {
    assert.ok(button)
    await act(async () => button.click())
  }
  if (change !== "late") {
    await f.event("focus")
    assert.match(f.container.textContent!, /今日の上限/)
    if (change === "resume") {
      t.mock.timers.setTime(midnight)
      await f.visibility("visible")
    } else await f.tick(1000)
  }
  assert.doesNotMatch(f.container.textContent!, /今日の上限/)
  assert.match(f.container.textContent!, change === "empty" ? /点検項目なし/ : /見出しの指定を確認/)
  if (button) assert.equal(button.getAttribute("aria-expanded"), "true")
  assert.equal(f.calls.length, 1)
})

test("daily usage notice expires independently of the saved inbox reply", async t => {
  const f = await fixture(t, 1, false, { state: "done", items: { heading: "attention" } }, midnight - 1000)
  f.state.replyDay = "2026-12-30"
  for (const label of ["やり直し", "やり直しを送る"]) {
    const button = [...f.container.querySelectorAll("button")].find(b => b.textContent?.includes(label))
    assert.ok(button)
    await act(async () => button.click())
  }
  assert.match(f.container.textContent!, /今日の上限/)
  await f.tick(1000)
  assert.doesNotMatch(f.container.textContent!, /今日の上限/)
  assert.match(f.container.textContent!, /やり直しを依頼しました/)
  assert.equal(f.posts().length, 1)
})
