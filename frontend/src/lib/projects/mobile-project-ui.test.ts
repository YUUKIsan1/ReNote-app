import assert from "node:assert/strict"
import { after, test } from "node:test"
import { createRequire } from "node:module"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const frontend = fileURLToPath(new URL("../../../", import.meta.url))
const req = createRequire(join(frontend, "package.json"))
const { build, stop } = req("esbuild")
const { Window } = req("happy-dom")
const directory = mkdtempSync(join(tmpdir(), "renote-mobile-project-"))
const outfile = join(directory, "fixture.cjs")
process.env.NEXT_PUBLIC_WORKERS_API_URL = "https://api.example"
const mocks = {
  "next/link": "import React from 'react';export default function Link({children,prefetch,...p}){return React.createElement('a',p,children)}",
  "next/navigation": "export const useSearchParams=()=>globalThis.__mobileProject.params;export const usePathname=()=>globalThis.__mobileProject.pathname??'/projects/41';export const useRouter=()=>({push(){},refresh(){},replace(){}})",
  "next/dynamic": "import React from 'react';export default function dynamic(loader){const C=React.lazy(()=>loader().then(defaultExport=>({default:defaultExport})));return props=>React.createElement(React.Suspense,{fallback:null},React.createElement(C,props))}",
  "@/lib/supabase/client": "export const createSupabaseBrowserClient=()=>({auth:{storageKey:'fixture',storage:{getItem:()=>JSON.stringify({user:{id:globalThis.__mobileProject.owner},access_token:globalThis.__mobileProject.owner})},getSession:async()=>({data:{session:globalThis.__mobileProject.owner?{user:{id:globalThis.__mobileProject.owner},access_token:globalThis.__mobileProject.owner}:null}}),onAuthStateChange(cb){const listeners=globalThis.__mobileProject.listeners;listeners.add(cb);return{data:{subscription:{unsubscribe(){listeners.delete(cb)}}}}}}})",
  "@/lib/product-events": "export const trackProjectRevisited=()=>{}",
  "@/hooks/useDocumentWikiLinks": "export const useDocumentWikiLinks=()=>undefined",
  "@/components/projects/ProjectBoardClient": "import React from 'react';export const ProjectBoardClient=()=>React.createElement('p',null,'既存ボード')",
  "@/components/tasks/WorkListSurface": "import React from 'react';export const WorkListSurface=()=>React.createElement('p',null,globalThis.__mobileProject.params.get('view')==='story'?'既存story':'既存PC一覧')",
}
await build({
  define: { "process.env.NEXT_PUBLIC_MASCOT_ENABLED": JSON.stringify("true") },
  absWorkingDir: frontend, outfile, platform: "node", format: "cjs", bundle: true, logLevel: "silent",
  stdin: { resolveDir: frontend, loader: "tsx", contents: "import React from'react';import MemosPage from './src/app/memos/page';import {ConfirmDialogProvider} from './src/components/common/ConfirmDialogProvider';export {openDb,listOutbox} from './src/lib/pwa/outbox';export {fetchQuickMemoPage} from './src/lib/api/memos';import{CreateFab}from'./src/components/dashboard/CreateFab';import{QuickMemoProvider,useQuickMemo}from'./src/components/memos/QuickMemoProvider';import{ProjectWorkClient}from'./src/components/projects/ProjectWorkClient';export{act,createElement}from'react';export{createRoot}from'react-dom/client';export{createMemo}from'./src/lib/api/memos';export{TASKS_CHANGED_EVENT,createTaskDocument}from'./src/lib/api/tasks';export{PROJECTS_CHANGED_EVENT}from'./src/lib/projects/events';export function TestApp(){if(globalThis.__mobileProject.memosPage)return <ConfirmDialogProvider><QuickMemoProvider><MemosPage/><Entries/></QuickMemoProvider></ConfirmDialogProvider>;return <QuickMemoProvider><Entries/>{globalThis.__mobileProject.showFab&&<CreateFab/>}<ProjectWorkClient projectId='41'/></QuickMemoProvider>}function Entries(){const{openQuickMemo}=useQuickMemo();return <button onClick={openQuickMemo}>共通メモ入口</button>}" },
  plugins: [{ name: "project-ui", setup(b) {
    b.onResolve({ filter: /^(?:react|react-dom)(?:\/.*)?$/ }, a => ({ path: req.resolve(a.path), external: true }))
    b.onResolve({ filter: /.*/ }, a => Object.hasOwn(mocks, a.path) ? { path: a.path, namespace: "mock" } : undefined)
    b.onLoad({ filter: /.*/, namespace: "mock" }, a => ({ contents: mocks[a.path], loader: "tsx", resolveDir: frontend }))
  } }],
})
const win = new Window({ url: "https://app.example/projects/41" })
for (const name of ["document", "navigator", "HTMLElement", "SVGElement", "HTMLTextAreaElement", "HTMLInputElement", "HTMLButtonElement", "HTMLSelectElement", "HTMLIFrameElement", "MutationObserver", "NodeFilter", "Element", "Node", "Event", "MouseEvent", "KeyboardEvent", "localStorage", "sessionStorage", "requestAnimationFrame", "cancelAnimationFrame"])
  Object.defineProperty(globalThis, name, { configurable: true, value: typeof win[name] === "function" && /AnimationFrame/.test(name) ? win[name].bind(win) : win[name] })
Object.defineProperty(globalThis, "window", { configurable: true, value: win })
globalThis.getComputedStyle = win.getComputedStyle.bind(win)
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const { act, createElement, createRoot, TestApp, openDb, listOutbox, fetchQuickMemoPage, createMemo, createTaskDocument, TASKS_CHANGED_EVENT, PROJECTS_CHANGED_EVENT } = createRequire(import.meta.url)(outfile)
const originalFetch = globalThis.fetch
after(() => { stop(); win.happyDOM.close(); rmSync(directory, { recursive: true, force: true }); globalThis.fetch = originalFetch })
function task(id, status, title, extra = {}) { return { id, status, title, scheduled_at: null, project_id: "41", project_name: "運用Project", created_at: "2026-11-21T01:00:00Z", labels: [], delegation_type: "other", status_option: null, ...extra } }
function doc(id, generated_at) { return { id, title: `資料${id}`, generated_at, document_kind: "knowledge", document_type: "draft", excerpt: `資料${id}の確認事項`, body: "# 本文\n\n全文を読む", project: { id: "41" }, external_source: "notion", external_id: "internal-only" } }
async function fixture(t, setup = () => {}) {
  const state = { showFab: true, pathname: "/projects/41", owner: "owner-a", listeners: new Set(), params: new URLSearchParams("view=overview"), desktop: false, mediaListeners: new Set(), calls: [], saved: [], failProject: false,
    project: { id: "41", name: "運用Project", description: "毎日の投稿を進める", outcome: "資料とタスクを一緒に使う", can_manage_invite: false, task_counts_by_status: { pending: 1, in_progress: 1, approved: 1 }, status_options: [] },
    tasks: [task("1", "pending", "未着手の確認", { scheduled_at: new Date(Date.now() + 2 * 86400000).toISOString(), external_url: "https://example.invalid/reference" }), task("2", "in_progress", "進行中の調査", { external_url: "https://example.invalid/reference" }), task("3", "approved", "完了した確認")],
    docs: [doc("11", "2026-11-21T01:00:00Z"), doc("12", "2026-11-20T01:00:00Z"), doc("13", "2026-11-19T01:00:00Z")],
  }
  setup(state)
  if (state.indexed) {
    const { IDBFactory, IDBKeyRange } = req("fake-indexeddb")
    const original = new Map()
    for (const [name, value] of Object.entries({ indexedDB: new IDBFactory(), IDBKeyRange, CustomEvent: win.CustomEvent })) {
      original.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
      Object.defineProperty(globalThis, name, { configurable: true, value })
    }
    t.after(() => {
      for (const [name, descriptor] of original) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor)
        else delete globalThis[name]
      }
    })
  }
  globalThis.__mobileProject = state
  win.matchMedia = () => ({ get matches() { return state.desktop }, addEventListener(_type, cb) { state.mediaListeners.add(cb) }, removeEventListener(_type, cb) { state.mediaListeners.delete(cb) } })
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input), "https://api.example")
    state.calls.push({ path: url.pathname, search: url.search, method: init.method ?? "GET" })
    if (state.beforeRequest) { const response = await state.beforeRequest(url, init); if (response) return response }
    let result
    if (url.pathname === "/api/v1/projects/41") {
      if (state.failProject || (init.method === "PATCH" && state.failProjectSave)) return new Response(JSON.stringify({ error: { code: "unavailable", message: "failed" } }), { status: 503 })
      if (init.method === "PATCH") {
        const patch = JSON.parse(init.body).project
        if (typeof patch.completed === "boolean") state.project.completed_at = patch.completed ? (state.project.completed_at ?? "2026-11-22T10:00:00Z") : null
        const fields = { ...patch }
        delete fields.completed
        Object.assign(state.project, fields)
      }
      result = { project: structuredClone(state.project) }
    } else if (url.pathname === "/api/v1/projects/41/tasks") result = state.taskPages ? state.taskPages[url.searchParams.get("cursor") ?? "first"] : { project: { id: "41" }, tasks: structuredClone(state.tasks), next_cursor: null }
    else if (url.pathname === "/api/v1/documents" && url.searchParams.get("capabilities") === "sheet" && state.sheetCapability !== undefined) result = { sheet_capabilities: { enabled: state.sheetCapability } }
    else if (url.pathname === "/api/v1/documents") result = state.docPages ? state.docPages[url.searchParams.get("cursor") ?? "first"] : { documents: structuredClone(state.docs), next_cursor: null }
    else if (url.pathname.startsWith("/api/v1/documents/")) result = { document: structuredClone(state.docs.find(d => d.id === url.pathname.split("/").at(-1))) }
    else if (url.pathname === "/api/v1/memos" && init.method === "POST") { const memo = JSON.parse(init.body).memo; state.saved.push(memo); result = { memo: { ...memo, id: "memo-1", created_at: new Date().toISOString() } } }
    else if (url.pathname === "/api/v1/memos") result = { memos: [] }
    else throw Error(`Unexpected fixture path ${url.pathname}`)
    return new Response(JSON.stringify(result), { status: 200, headers: { "Content-Type": "application/json" } })
  }
  const container = document.createElement("div"); document.body.append(container)
  const root = createRoot(container)
  const render = () => root.render(createElement(TestApp))
  await act(async () => render())
  const flush = async () => { await act(async () => { await new Promise(r => setTimeout(r, 20)) }) }
  await flush()
  t.after(async () => { await act(() => root.unmount()); container.remove(); localStorage.clear() })
  return { state, container, flush,
    navigate: async view => { state.params = new URLSearchParams(view ? `view=${view}` : ""); await act(async () => render()); await flush() },
    desktop: async () => { state.desktop = true; await act(async () => { for (const cb of state.mediaListeners) cb() }) },
    click: async text => { const button = [...container.querySelectorAll("button")].find(e => (e.textContent.trim() === text || e.getAttribute("aria-label") === text || e.getAttribute("aria-label")?.startsWith(text + " "))); assert.ok(button, `button ${text}`); await act(async () => button.click()); await flush() },
    fill: async text => { const input = container.querySelector("textarea"); assert.ok(input); await act(async () => { Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value").set.call(input, text); input.dispatchEvent(new win.Event("input", { bubbles: true })) }) },
    owner: async id => { state.owner = id; await act(async () => { for (const cb of state.listeners) cb("SIGNED_IN", { user: { id } }) }); await flush() },
  }
}

test("Project memo is available only inside the mascot and keeps its Project destination", async t => {
  const f = await fixture(t, s => { s.showFab = true })
  assert.equal(Boolean([...f.container.querySelectorAll("button")].find(button => button.textContent === "メモを残す")), false)
  await f.click("マスコットメニュー")
  assert.ok(f.container.querySelector('[role="menuitem"]'))
  await f.click("メモを残す")
  await f.fill("マスコットからProjectへ")
  await f.click("保存する")
  assert.equal(f.state.saved[0].project_id, "41")
})

test("overview has the shared status/progress/deadline, one next task and latest two documents", async t => {
  const f = await fixture(t)
  assert.match(f.container.textContent, /1 \/ 3 完了/)
  assert.match(f.container.textContent, /あと2日/)
  assert.equal(f.container.querySelector('[role="progressbar"]').getAttribute("aria-valuenow"), "33")
  const navigation = f.container.querySelector('nav[aria-label="プロジェクトビュー"]')
  assert.match(navigation.textContent, /概要タスク\(3\)ドキュメント\(3\)/)
  assert.ok(navigation.querySelector('a[href="/projects/41?view=documents"]'))
  assert.doesNotMatch(navigation.textContent, /成果物/)
  for (const text of ["目的", "進行中の調査", "資料11", "資料12"]) assert.ok(f.container.textContent.includes(text), text)
  assert.ok(f.container.querySelector('a[href="/documents/11?project_id=41"]'))
  assert.doesNotMatch(f.container.textContent, /未着手の確認|完了した確認|資料13|internal-only|PRO|配信予約|法務/)
  assert.ok(f.container.querySelector('a[href="/projects/41"]'))
})
test("mobile task filters preserve the default task URL, completed styling and create route", async t => {
  const f = await fixture(t); await f.navigate("")
  assert.ok(f.container.querySelector('a[href="/projects/41/new?view=inbox"]'))
  await f.click("完了")
  assert.match(f.container.textContent, /完了した確認/); assert.doesNotMatch(f.container.textContent, /進行中の調査|未着手の確認/)
  assert.ok(f.container.querySelector(".line-through"))
  await f.click("進行中"); assert.doesNotMatch(f.container.textContent, /完了した確認/)
  await f.navigate("board"); assert.doesNotMatch(f.container.textContent, /既存ボード/)
  await f.desktop(); assert.match(f.container.textContent, /既存ボード/)
  await f.navigate("story"); assert.match(f.container.textContent, /既存story/)
})
test("documents render real excerpts and deduplicated links without internal source names", async t => {
  const f = await fixture(t); await f.navigate("documents")
  assert.match(f.container.textContent, /資料11の確認事項/)
  assert.ok(f.container.querySelector('a[href="/documents/11?project_id=41"]'))
  assert.equal(f.container.querySelector('[aria-label="ドキュメント本文"]'), null)
  assert.equal(f.state.calls.some(c => c.path === "/api/v1/documents/11"), false)
  assert.match(f.container.textContent, /参照リンク/)
  assert.equal(f.container.querySelectorAll('a[href="https://example.invalid/reference"]').length, 1)
  assert.doesNotMatch(f.container.textContent, /notion|internal-only/)
})
test("deadline/reference rows are omitted when the Project has no corresponding data", async t => {
  const f = await fixture(t, s => { s.tasks = s.tasks.map(t => ({ ...t, scheduled_at: null, external_url: null })) })
  assert.doesNotMatch(f.container.textContent, /あと\d+日|期限/)
  await f.navigate("documents"); assert.doesNotMatch(f.container.textContent, /参照リンク/)
})
test("project memo carries project_id; reopening from the common entry does not carry it", async t => {
  const f = await fixture(t)
  await f.click("マスコットメニュー"); await f.click("メモを残す"); await f.fill("Project用のメモ"); await f.click("保存する")
  assert.deepEqual(f.state.saved[0], { memo_text: "Project用のメモ", mode: "quick", project_id: "41" })
  await act(async () => f.container.querySelector('button[aria-label="閉じる"]').click())
  await f.click("共通メモ入口"); await f.fill("共通のメモ"); await f.click("保存する")
  assert.deepEqual(f.state.saved[1], { memo_text: "共通のメモ", mode: "quick" })
})
test("opening another memo entry cannot reassign a draft that is already open", async t => {
  const f = await fixture(t)
  await f.click("マスコットメニュー"); await f.click("メモを残す"); await f.fill("保存先を保持")
  await f.click("共通メモ入口"); await f.click("保存する")
  assert.equal(f.state.saved[0].project_id, "41")
})
test("account switch blocks a project memo from being saved under a different owner", async t => {
  const f = await fixture(t)
  await f.click("マスコットメニュー"); await f.click("メモを残す"); await f.fill("元のアカウントのメモ")
  await f.owner("owner-b")
  assert.equal(f.container.querySelector('[role="dialog"]'), null)
  assert.doesNotMatch(f.container.textContent, /元のアカウントのメモ/)
  await assert.rejects(createMemo({ memo_text: "元のメモ", mode: "quick", project_id: "41" }, "owner-a"), /アカウントが変わりました/)
  assert.equal(f.state.saved.length, 0)
})

test("deadline and document count include later pages; more reveals the remaining cards", async t => {
  const f = await fixture(t, s => {
    s.project.task_counts_by_status = { approved: 100, pending: 1 }
    const last = task("101", "pending", "最後のページのタスク", { scheduled_at: new Date(Date.now() + 86400000).toISOString() })
    s.taskPages = { first: { project: { id: "41" }, tasks: Array.from({ length: 100 }, (_, i) => task(String(i + 1), "approved", "完了済み")), next_cursor: "second" }, second: { project: { id: "41" }, tasks: [last], next_cursor: null } }
    s.docPages = { first: { documents: Array.from({ length: 20 }, (_, i) => doc(String(i + 11), "2026-11-21T00:00:00Z")), next_cursor: "second" }, second: { documents: [doc("31", "2026-11-20T00:00:00Z")], next_cursor: null } }
  })
  assert.match(f.container.textContent, /100 \/ 101 完了/)
  assert.match(f.container.textContent, /最後のページのタスク/)
  assert.match(f.container.textContent, /あと1日/)
  await f.navigate("documents")
  assert.match(f.container.querySelector('nav[aria-label="プロジェクトビュー"]').textContent, /ドキュメント\(21\)/)
  assert.equal(f.container.querySelector('section[aria-label="プロジェクトのドキュメント一覧"]').querySelectorAll("li").length, 20)
  await f.click("さらに読み込む")
  assert.equal(f.container.querySelector('section[aria-label="プロジェクトのドキュメント一覧"]').querySelectorAll("li").length, 21)
})
test("repeated cursors stop with an error instead of looping requests or showing a false total", async t => {
  const f = await fixture(t, s => { s.docPages = { first: { documents: s.docs, next_cursor: "loop" }, loop: { documents: s.docs, next_cursor: "loop" } } })
  await f.navigate("documents")
  assert.equal(f.state.calls.filter(c => c.path === "/api/v1/documents").length, 2)
  assert.match(f.container.textContent, /一覧を取得できません/)
  assert.match(f.container.querySelector('nav[aria-label="プロジェクトビュー"]').textContent, /ドキュメント\(—\)/)
})
test("keyboard shortcut from a Project still opens a memo without project_id", async t => {
  const f = await fixture(t)
  await act(async () => win.dispatchEvent(new win.KeyboardEvent("keydown", { key: "m", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true })))
  await f.flush(); await f.fill("ショートカットのメモ"); await f.click("保存する")
  assert.equal(f.state.saved.length, 1)
  assert.equal(Object.hasOwn(f.state.saved[0], "project_id"), false)
})

test("mobile Task creation notice uses the returned Task's real status", async t => {
  const f = await fixture(t)
  await f.navigate("&created=1")
  assert.match(f.container.textContent, /作業を保存しました/)
  assert.match(f.container.textContent, /現在のステータス/)
  assert.ok(f.container.querySelector('a[href="/tasks/1"]'))
})

test("purpose editing keeps an unsaved draft after failure and saves through the existing Project PATCH", async t => {
  const f = await fixture(t, s => { s.failProjectSave = true })
  await act(async () => f.container.querySelector('button[aria-label="プロジェクトの説明を編集"]').click())
  await f.fill("更新する目的")
  const blur = async () => { await act(async () => f.container.querySelector("textarea").dispatchEvent(new win.Event("focusout", { bubbles: true }))); await f.flush() }
  await blur()
  assert.match(f.container.textContent, /入力内容を残しています/)
  assert.equal(f.container.querySelector("textarea").value, "更新する目的")
  f.state.failProjectSave = false; await blur()
  assert.equal(f.state.project.description, "更新する目的")
  assert.equal(f.container.querySelector("textarea"), null)
})

function pendingResponse() { let resolve; const promise = new Promise(r => { resolve = r }); return { promise, resolve } }
const jsonResponse = value => new Response(JSON.stringify(value), { headers: { "Content-Type": "application/json" } })
test("Task refresh preserves rows until all pages succeed and does not re-read Documents", async t => {
  const f = await fixture(t); await f.navigate("")
  const docsBefore = f.state.calls.filter(c => c.path === "/api/v1/documents").length
  const second = pendingResponse()
  f.state.beforeRequest = async url => {
    if (url.pathname !== "/api/v1/projects/41/tasks") return
    if (url.searchParams.has("cursor")) return second.promise
    return jsonResponse({ project: { id: "41" }, tasks: [task("99", "pending", "更新後の前半")], next_cursor: "second" })
  }
  await act(async () => window.dispatchEvent(new Event(TASKS_CHANGED_EVENT))); await f.flush()
  assert.match(f.container.textContent, /進行中の調査/)
  assert.doesNotMatch(f.container.textContent, /更新後の前半/)
  assert.equal(f.state.calls.filter(c => c.path === "/api/v1/documents").length, docsBefore)
  await act(async () => second.resolve(jsonResponse({ project: { id: "41" }, tasks: [task("100", "pending", "更新後の後半")], next_cursor: null })))
  await f.flush()
  assert.match(f.container.textContent, /更新後の前半.*更新後の後半/s)
  assert.doesNotMatch(f.container.textContent, /進行中の調査/)
})
test("failed refresh keeps existing rows; a denied refresh removes them", async t => {
  const f = await fixture(t); await f.navigate("")
  f.state.beforeRequest = async url => url.pathname.endsWith("/tasks") ? new Response("{}", { status: 503 }) : undefined
  await act(async () => window.dispatchEvent(new Event(TASKS_CHANGED_EVENT))); await f.flush()
  assert.match(f.container.textContent, /進行中の調査/)
  assert.match(f.container.textContent, /一覧を取得できません/)
  f.state.beforeRequest = async url => url.pathname.endsWith("/tasks") ? new Response("{}", { status: 403 }) : undefined
  await act(async () => window.dispatchEvent(new Event(TASKS_CHANGED_EVENT))); await f.flush()
  assert.doesNotMatch(f.container.textContent, /進行中の調査/)
})
test("desktop work defers shared collections until overview or Documents needs them", async t => {
  const f = await fixture(t, s => { s.desktop = true; s.params = new URLSearchParams() })
  assert.match(f.container.textContent, /既存PC一覧/)
  assert.equal(f.state.calls.some(c => c.path.endsWith("/tasks") || c.path === "/api/v1/documents"), false)
  await f.navigate("board")
  assert.equal(f.state.calls.some(c => c.path.endsWith("/tasks") || c.path === "/api/v1/documents"), false)
  await f.navigate("overview")
  assert.match(f.container.textContent, /進行中の調査/)
  const read = f.state.calls.find(c => c.path === "/api/v1/documents")
  assert.equal(new URLSearchParams(read.search).get("limit"), "50")
})
test("mobile task chips include counts and desktop task header keeps outcome editing", async t => {
  const f = await fixture(t); await f.navigate("")
  for (const name of ["すべて 3件", "進行中 2件", "完了 1件"]) assert.ok(f.container.querySelector('button[aria-label="' + name + '"]'))
  await f.desktop(); await f.flush()
  const edit = [...f.container.querySelectorAll('header button')].find(e => e.textContent.includes("資料とタスクを一緒に使う"))
  assert.ok(edit)
  await act(async () => edit.click())
  const input = f.container.querySelector('header input')
  assert.ok(input)
  await act(async () => { Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value").set.call(input, "PCから更新した成果"); input.dispatchEvent(new win.Event("input", { bubbles: true })) })
  await act(async () => input.dispatchEvent(new win.Event("focusout", { bubbles: true }))); await f.flush()
  assert.equal(f.state.project.outcome, "PCから更新した成果")
})

test("Document refresh keeps the same card nodes until the replacement pages complete", async t => {
  const f = await fixture(t); await f.navigate("documents")
  const selector = 'a[href="/documents/11?project_id=41"]'
  const card = f.container.querySelector(selector)
  assert.ok(card)
  const second = pendingResponse()
  f.state.beforeRequest = async url => {
    if (url.pathname !== "/api/v1/documents") return
    if (url.searchParams.has("cursor")) return second.promise
    return jsonResponse({ documents: [doc("99", "2026-11-22T01:00:00Z")], next_cursor: "second" })
  }
  await act(async () => window.dispatchEvent(new Event(PROJECTS_CHANGED_EVENT))); await f.flush()
  assert.equal(f.container.querySelector(selector), card)
  assert.doesNotMatch(f.container.textContent, /資料99/)
  await act(async () => second.resolve(jsonResponse({ documents: [], next_cursor: null }))); await f.flush()
  assert.match(f.container.textContent, /資料99/)
  assert.equal(f.container.querySelector(selector), null)
})
test("real create FAB returns on desktop work and opens an unscoped memo", async t => {
  const f = await fixture(t, s => { s.showFab = true })
  await f.navigate("")
  assert.ok(f.container.querySelector('button[aria-label="マスコットメニュー"]'))
  f.state.pathname = "/dashboard"
  await f.desktop(); await f.navigate("")
  assert.ok(f.container.querySelector('button[aria-label="作成する"]'))
  await f.click("作成する"); await f.click("メモ"); await f.fill("PCの共通メモ"); await f.click("保存する")
  assert.equal(Object.hasOwn(f.state.saved[0], "project_id"), false)
})

test("Project access denial clears old lists and invalidates in-flight collection responses", async t => {
  const f = await fixture(t); await f.navigate("")
  const project = pendingResponse(), tasks = pendingResponse()
  f.state.beforeRequest = async url => {
    if (url.pathname === "/api/v1/projects/41") return project.promise
    if (url.pathname.endsWith("/tasks")) return tasks.promise
  }
  await act(async () => window.dispatchEvent(new Event(TASKS_CHANGED_EVENT))); await f.flush()
  await act(async () => {
    project.resolve(new Response("{}", { status: 403 }))
    tasks.resolve(jsonResponse({ project: { id: "41" }, tasks: [task("88", "pending", "拒否前の遅延データ")], next_cursor: null }))
  }); await f.flush()
  assert.doesNotMatch(f.container.textContent, /進行中の調査|拒否前の遅延データ/)
  const renewed = pendingResponse()
  f.state.beforeRequest = async url => url.pathname.endsWith("/tasks") ? renewed.promise : undefined
  await f.click("もう一度試す"); await f.flush()
  assert.doesNotMatch(f.container.textContent, /拒否前の遅延データ|進行中の調査/)
  await act(async () => renewed.resolve(jsonResponse({ project: { id: "41" }, tasks: [], next_cursor: null })))
})

test("creating a Document from a Task still refreshes the Project document collection", async t => {
  const f = await fixture(t); await f.navigate("documents")
  const before = f.state.calls.filter(c => c.path === "/api/v1/documents").length
  f.state.beforeRequest = async url => {
    if (url.pathname !== "/api/v1/tasks/2/create_document") return
    const created = doc("99", "2026-11-22T01:00:00Z")
    f.state.docs.push(created)
    return jsonResponse({ document: created, task: f.state.tasks[1] })
  }
  await act(async () => createTaskDocument("2", { title: "Taskからの資料", document_type: "draft" })); await f.flush()
  assert.match(f.container.textContent, /資料99/)
  assert.ok(f.state.calls.filter(c => c.path === "/api/v1/documents").length > before)
})

test("owner completes and reopens the Project without changing Task progress or memo access", async t => {
  const f = await fixture(t, s => { s.project.role = "owner"; s.project.completed_at = null })
  await f.click("✓ 完了")
  assert.equal(f.container.querySelector('h1').classList.contains("line-through"), true)
  assert.match(f.container.textContent, /プロジェクトを完了しました/)
  assert.equal(f.container.querySelector('[aria-label="タスクの進捗"]').getAttribute("aria-valuenow"), "33")
  await f.click("マスコットメニュー")
  assert.ok(f.container.querySelector('[role="menuitem"]'))
  assert.ok([...f.container.querySelectorAll('button')].find(e => e.textContent.includes("メモを残す")))
  await f.click("マスコットメニュー")
  await f.click("再開する")
  assert.equal(f.container.querySelector('h1').classList.contains("line-through"), false)
  assert.match(f.container.textContent, /プロジェクトを再開しました/)
  assert.equal(f.state.calls.filter(c => c.method === "PATCH").length, 2)
})

test("members, legacy Workers and malformed completion state have no completion controls", async t => {
  const f = await fixture(t, s => { s.project.role = "editor"; s.project.completed_at = null })
  const control = () => [...f.container.querySelectorAll('button')].some(e => /✓ 完了|再開する/.test(e.textContent))
  assert.equal(control(), false)
  f.state.project.role = "owner"; delete f.state.project.completed_at
  await act(async () => window.dispatchEvent(new Event(PROJECTS_CHANGED_EVENT))); await f.flush()
  assert.equal(control(), false)
  f.state.project.completed_at = "invalid"
  await act(async () => window.dispatchEvent(new Event(PROJECTS_CHANGED_EVENT))); await f.flush()
  assert.equal(control(), false)
})

test("completion failure keeps the previous state and permits an explicit retry", async t => {
  const f = await fixture(t, s => { s.project.role = "owner"; s.project.completed_at = null; s.failProjectSave = true })
  await f.click("✓ 完了")
  assert.match(f.container.textContent, /保存できませんでした/)
  assert.equal(f.container.querySelector('h1').classList.contains("line-through"), false)
  f.state.failProjectSave = false
  await f.click("✓ 完了")
  assert.equal(f.container.querySelector('h1').classList.contains("line-through"), true)
})

test("completion stays disabled while saving and a late response cannot overwrite a new owner's Project", async t => {
  const f = await fixture(t, s => { s.project.role = "owner"; s.project.completed_at = null })
  const response = pendingResponse()
  f.state.beforeRequest = async (_url, init) => init.method === "PATCH" ? response.promise : undefined
  await f.click("✓ 完了")
  const saving = [...f.container.querySelectorAll('button')].find(e => e.textContent === "保存中…")
  assert.ok(saving?.disabled)
  assert.equal(saving.getAttribute("aria-busy"), "true")
  assert.ok(saving.querySelector('[aria-hidden="true"].motion-safe\\:animate-spin'))
  assert.equal(saving.querySelector("[data-label]")?.getAttribute("data-label"), "✓ 完了")
  await act(async () => saving.click()); await f.flush()
  assert.equal(f.state.calls.filter(c => c.method === "PATCH").length, 1)
  await f.owner("owner-b")
  assert.equal(f.container.querySelector('h1').classList.contains("line-through"), false)
  await act(async () => response.resolve(jsonResponse({ project: { ...f.state.project, completed_at: "2026-11-22T10:00:00Z" } }))); await f.flush()
  assert.equal(f.container.querySelector('h1').classList.contains("line-through"), false)
  assert.doesNotMatch(f.container.textContent, /プロジェクトを完了しました/)
})

test("m2: 実DrawerでページとスプシのProject文脈を示し、キャンセルとEscapeで閉じる", async t => {
  const f = await fixture(t, s => { s.sheetCapability = true })
  await f.navigate("documents")
  await f.click("新規作成")
  await f.flush()
  let sheet = document.querySelector('[data-slot="drawer-dialog"]')
  assert.ok(sheet)
  assert.match(sheet.textContent, /作成するアイテムを選択/)
  assert.equal(sheet.querySelectorAll("a").length, 2)
  assert.equal(sheet.querySelectorAll("a")[1].getAttribute("href"), "/documents/new?project_id=41&return_to=project&format=sheet")
  assert.match(sheet.querySelectorAll("a")[1].textContent, /スプシ/)
  assert.equal(sheet.querySelector("a").getAttribute("href"), "/documents/new?project_id=41&return_to=project")
  assert.match(sheet.querySelector("a").textContent, /ページ/)
  assert.doesNotMatch(sheet.textContent, /フォルダ|テンプレート|スプレッドシート/)
  await act(async () => [...sheet.querySelectorAll("button")].find(b => b.textContent === "キャンセル").click())
  await f.flush()
  assert.equal(document.querySelector('[data-slot="drawer-dialog"]'), null)
  assert.equal(f.state.params.get("view"), "documents")
  await f.click("新規作成")
  await f.flush()
  sheet = document.querySelector('[data-slot="drawer-dialog"]')
  assert.ok(sheet)
  await act(async () => sheet.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })))
  await f.flush()
  assert.equal(document.querySelector('[data-slot="drawer-dialog"]'), null)
  assert.equal(f.state.params.get("view"), "documents")
})

test("sheet entry stays hidden on the Project Drawer when the legacy Worker omits capabilities", async t => {
  const f = await fixture(t)
  await f.navigate("documents"); await f.click("新規作成"); await f.flush()
  const drawer = document.querySelector('[data-slot="drawer-dialog"]')
  assert.ok(drawer)
  assert.equal(drawer.querySelectorAll('a').length, 1)
  assert.equal(drawer.querySelector('a').getAttribute('href'), '/documents/new?project_id=41&return_to=project')
  assert.equal(Boolean(drawer.querySelector('a[href*="format=sheet"]')), false)
})

test("mobile lazy pages show the first tasks without documents and use full counts", async t => {
  const f = await fixture(t, s => {
    s.params = new URLSearchParams()
    s.project.document_count = 500
    s.project.nearest_scheduled_at = new Date(Date.now() + 86400000).toISOString()
    s.project.task_counts_by_status = { pending: 999, approved: 1 }
    s.taskPages = {
      first: { project: { id: "41" }, tasks: [s.tasks[0]], next_cursor: "next" },
      next: { project: { id: "41" }, tasks: [s.tasks[0], s.tasks[2]], next_cursor: null }
    }
  })
  const calls = () => f.state.calls.filter(c => c.path.endsWith("/tasks"))
  assert.equal(calls().length, 1)
  assert.equal(new URLSearchParams(calls()[0].search).get("limit"), "20")
  assert.ok(!f.state.calls.some(c => c.path === "/api/v1/documents"))
  assert.ok(f.container.querySelector('button[aria-label="進行中 999件"]'))
  assert.match(f.container.textContent, /ドキュメント[(]500[)]/)
  assert.match(f.container.textContent, /あと1日/)
  assert.doesNotMatch(f.container.textContent, /完了した確認/)
  await f.click("さらに表示する"); await f.flush()
  assert.match(f.container.textContent, /完了した確認/)
  assert.equal(f.container.textContent.split("未着手の確認").length, 2)
  await f.click("進行中"); await f.flush()
  assert.match(calls().at(-1).search, /scope=active/)
  assert.doesNotMatch(f.container.textContent, /完了した確認/)
})

test("the project quick memo appends a cursor page, deduplicates and searches beyond the first page", async t => {
  const f = await fixture(t)
  const recent = { id: "9", status: "stored", memo_text: "先頭のメモ", created_at: "2026-12-27T03:00:00Z" }
  const old = { ...recent, id: "8", memo_text: "過去のメモ" }
  const calls = []
  const searches = []
  f.state.beforeRequest = async (url, init) => {
    if (url.pathname === "/api/v1/memos/search") {
      searches.push({ url, init })
      return jsonResponse({ memos: [{ ...old, id: "1", memo_text: "検索結果" }] })
    }
    if (url.pathname !== "/api/v1/memos") return
    calls.push(url.searchParams)
    if (url.searchParams.get("cursor")) return jsonResponse({ memos: [recent, old] })
    return jsonResponse({ memos: [recent], next_cursor: "page2" })
  }
  await f.click("共通メモ入口"); await f.flush()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].get("limit"), "50")
  assert.equal(calls[0].get("scope"), "quick")
  await f.click("さらに読み込む"); await f.flush()
  assert.equal(calls[1].get("cursor"), "page2")
  assert.equal(f.container.textContent.split("先頭のメモ").length, 2)
  assert.match(f.container.textContent, /過去のメモ/)
  const input = f.container.querySelector('input[type="search"]')
  await act(async () => input.dispatchEvent(new win.Event("compositionstart", { bubbles: true })))
  await act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value").set.call(input, "検索")
    input.dispatchEvent(new win.Event("input", { bubbles: true }))
  })
  await act(async () => new Promise(r => setTimeout(r, 300)))
  assert.equal(calls.length, 2)
  assert.equal(searches.length, 0)
  await act(async () => input.dispatchEvent(new win.Event("compositionend", { bubbles: true })))
  await act(async () => new Promise(r => setTimeout(r, 300)))
  assert.equal(searches.length, 1)
  assert.equal(searches[0].url.search, "")
  assert.equal(searches[0].init.method, "POST")
  assert.match(new Headers(searches[0].init.headers).get("Authorization"), /^Bearer /)
  assert.equal(JSON.parse(searches[0].init.body).q, "検索")
  assert.ok(f.state.calls.every(c => !decodeURIComponent(c.search).includes("検索")))
  assert.ok(Object.keys(localStorage).every(k => !k.includes("検索")))
  assert.match(f.container.textContent, /検索結果/)
})

test("scoped Project views fetch only the needed pages and recover after a failed append", async t => {
  const f = await fixture(t, s => {
    s.project.document_count = 21
    s.project.nearest_scheduled_at = null
  })
  const queries = path => f.state.calls.filter(c => c.path === path).map(c => new URLSearchParams(c.search))
  const docs = "/api/v1/documents"
  const tasks = "/api/v1/projects/41/tasks"
  assert.equal(queries(docs)[0].get("limit"), "2")
  assert.equal(queries(tasks)[0].get("scope"), "next")
  let attempt = 0
  f.state.beforeRequest = async url => {
    if (url.pathname === tasks) return jsonResponse({ project: { id: "41" }, tasks: [], next_cursor: "links" })
    if (url.pathname !== docs) return
    if (!url.searchParams.has("cursor")) return jsonResponse({ documents: [f.state.docs[0]], next_cursor: "later" })
    if (++attempt === 1) return new Response("{}", { status: 503 })
    return jsonResponse({ documents: [f.state.docs[1]], next_cursor: null })
  }
  await f.navigate("documents")
  assert.equal(queries(docs).at(-1).get("limit"), "20")
  assert.equal(queries(tasks).at(-1).get("scope"), "references")
  assert.equal(queries(tasks).length, 2)
  await f.click("さらに読み込む"); await f.flush()
  assert.match(f.container.textContent, /資料11/)
  assert.match(f.container.textContent, /一覧を取得できません/)
  await f.click("もう一度試す"); await f.flush()
  assert.match(f.container.textContent, /資料11.*資料12/s)
  assert.equal(queries(docs).at(-1).get("cursor"), "later")
})

test("a late Quick Memo page cannot add an old owner's rows after switching accounts", async t => {
  const f = await fixture(t)
  const pending = pendingResponse()
  const recent = { id: "8", status: "stored", memo_text: "切替前の記録", created_at: "2026-12-28T10:20:00Z" }
  f.state.beforeRequest = async url => {
    if (url.pathname !== "/api/v1/memos") return
    if (url.searchParams.has("cursor")) return pending.promise
    return jsonResponse({ memos: [recent], next_cursor: "page2" })
  }
  await f.click("共通メモ入口"); await f.flush()
  assert.match(f.container.textContent, /切替前の記録/)
  await f.click("さらに読み込む")
  await f.owner("owner-b")
  await act(async () => pending.resolve(jsonResponse({ memos: [{ ...recent, id: "3", memo_text: "古い応答" }] })))
  await f.flush()
  assert.doesNotMatch(f.container.textContent, /切替前の記録|古い応答/)
})

function pagedProject(s) {
  s.params = new URLSearchParams()
  s.project.document_count = 21
  s.project.nearest_scheduled_at = null
  s.taskPages = {
    first: { project: { id: "41" }, tasks: [s.tasks[0]], next_cursor: "second" },
    second: { project: { id: "41" }, tasks: [s.tasks[1]] },
  }
}

for (const status of [403, 404]) test(`task page ${status} revokes the whole project even with a pending metadata refresh`, async t => {
  const f = await fixture(t, pagedProject)
  const pending = pendingResponse()
  f.state.beforeRequest = async url => {
    if (url.pathname === "/api/v1/projects/41") return pending.promise
    if (url.searchParams.has("cursor")) return new Response("{}", { status })
  }
  await act(async () => window.dispatchEvent(new Event(PROJECTS_CHANGED_EVENT)))
  await f.flush()
  assert.match(f.container.textContent, /運用Project/)
  await f.click("さらに表示する")
  assert.doesNotMatch(f.container.textContent, /運用Project|未着手の確認/)
  await act(async () => pending.resolve(jsonResponse({ project: f.state.project })))
  await f.navigate("overview")
  assert.doesNotMatch(f.container.textContent, /運用Project|毎日の投稿|資料11|未着手の確認/)
  assert.match(f.container.textContent, /プロジェクト一覧/)
})

test("document denial does not hide a reference page failure and same-cursor retry", async t => {
  const f = await fixture(t, pagedProject)
  const cursors = []
  f.state.beforeRequest = async url => {
    if (url.pathname === "/api/v1/documents") return new Response("{}", { status: 404 })
    if (!url.searchParams.has("cursor")) return
    cursors.push(url.searchParams.get("cursor"))
    if (cursors.length === 1) return new Response("{}", { status: 503 })
    return jsonResponse({ project: { id: "41" }, tasks: [task("5", "pending", "参照先", { external_url: "https://example.invalid/later" })] })
  }
  await f.navigate("documents")
  await f.click("参照リンクをさらに表示する")
  assert.match(f.container.textContent, /オーナーのみ/)
  assert.match(f.container.textContent, /参照リンクを取得できません/)
  await f.click("参照リンクを再取得する")
  assert.deepEqual(cursors, ["second", "second"])
  assert.ok(f.container.querySelector('a[href="https://example.invalid/later"]'))
})

for (const status of [404, 503]) test(`created task lookup ${status} does not strand the first page`, async t => {
  const f = await fixture(t, s => {
    pagedProject(s)
    s.params.set("created", "88")
    s.beforeRequest = async url => {
      if (url.pathname === "/api/v1/tasks/88") return new Response("{}", { status })
    }
  })
  assert.match(f.container.textContent, /未着手の確認/)
  await f.click("さらに表示する")
  assert.match(f.container.textContent, /進行中の調査/)
  assert.equal(f.state.calls.filter(c => c.path === "/api/v1/tasks/88").length, 1)
})

async function typeSearch(f, value) {
  const input = f.container.querySelector('input[type="search"]')
  await act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value").set.call(input, value)
    input.dispatchEvent(new win.Event("input", { bubbles: true }))
  })
}

// Make list loads and retries outlast the fixture's initial render and click flushes.
async function delayedMemoResponse(data) {
  await new Promise(resolve => setTimeout(resolve, 160))
  return jsonResponse(data)
}

async function waitForMemoUI(f, ready) {
  const deadline = performance.now() + 5000
  while (!ready() || f.container.querySelector('[role="status"][aria-busy="true"]')) {
    assert.ok(performance.now() < deadline, "memo UI did not settle within 5 seconds")
    await f.flush()
  }
}

async function searchAndWait(f, value) {
  const before = f.state.calls.length
  await typeSearch(f, value)
  // Do not mistake the previous results or the debounce interval for completion.
  await waitForMemoUI(f, () => f.state.calls.slice(before).some(call => call.path === "/api/v1/memos/search"))
}

for (const memosPage of [true, false]) {
  const surface = memosPage ? "memo page" : "common quick memo"
  for (const action of ["search", "save", "offline"]) {
    test(`${surface} discards old input before ${action} when auth notification is late`, async t => {
      const sent = []
      const f = await fixture(t, s => {
        s.memosPage = memosPage
        s.indexed = true
        s.beforeRequest = async (url, init) => {
          if (!url.pathname.startsWith("/api/v1/memos")) return
          if (init.body) sent.push({ user: new Headers(init.headers).get("Authorization"), path: url.pathname })
          if (url.pathname.endsWith("/search")) return jsonResponse({ memos: [] })
          if (!init.body && s.owner === "owner-a") return delayedMemoResponse({
            memos: [{ id: "8", memo_text: "以前の記録", status: "stored", created_at: "2026-12-27T00:00:00Z" }],
          })
        }
      })
      if (!memosPage) await f.click("共通メモ入口")
      await waitForMemoUI(f, () => f.container.textContent.includes("以前の記録"))
      assert.match(f.container.textContent, /以前の記録/)
      await f.fill("利用者Aの下書き")
      await typeSearch(f, "利用者Aの検索語")
      f.state.owner = "owner-b" // deliberately don't fire onAuthStateChange
      if (action === "offline") {
        Object.defineProperty(navigator, "onLine", { configurable: true, value: false })
        t.after(() => { delete navigator.onLine })
      }
      if (action !== "search") await f.click("保存する")
      await waitForMemoUI(f, () => ![...f.container.querySelectorAll("textarea,input")].some(input => input.value.includes("利用者A")))
      assert.deepEqual(sent, [])
      assert.deepEqual(await listOutbox("owner-b"), [])
      assert.deepEqual(await listOutbox("owner-a"), [])
      assert.doesNotMatch(f.container.textContent, /以前の記録|利用者A/)
      for (const input of f.container.querySelectorAll("textarea,input")) assert.doesNotMatch(input.value, /利用者A/)
      if (memosPage) {
        await f.fill("利用者Bの下書き")
        if (action !== "offline") {
          await f.click("保存する")
          assert.deepEqual(sent, [{ user: "Bearer owner-b", path: "/api/v1/memos" }])
        }
      }
    })
  }
}

async function savedViews() {
  const db = await openDb()
  try {
    const read = db.transaction("snapshots").objectStore("snapshots").getAll()
    return await new Promise((resolve, reject) => {
      read.onsuccess = () => resolve(read.result)
      read.onerror = () => reject(read.error)
    })
  } finally { db.close() }
}

for (const scenario of ["normal", "eviction", "write failure"]) {
  test(`protected search excludes old text from IndexedDB, late pages and offline search after ${scenario}`,
    t => checkProtectedSearch(t, scenario))
}

async function checkProtectedSearch(t, scenario) {
  const old = { id: "78", status: "stored", created_at: "2026-12-27T01:00:00Z", memo_text: "旧本文の秘密" }
  const locked = { ...old, memo_text: "施錠後の名前", protection_label: "施錠後の名前", protection_enabled: true, locked: true }
  const pending = pendingResponse()
  let delayed = false
  let offline = false
  const f = await fixture(t, s => {
    s.memosPage = true
    s.indexed = true
    s.beforeRequest = async url => {
      if (offline) throw new TypeError("Failed to fetch")
      if (url.pathname.endsWith("/search")) {
        // Exercise a response that arrives after the former 300 ms fixed wait.
        return delayedMemoResponse({ memos: [locked], next_cursor: "private-cursor" })
      }
      const cursor = url.searchParams.get("cursor")
      if (cursor?.startsWith("bulk-")) return jsonResponse({ memos: Array.from({ length: 50 }, (_, n) =>
        ({ ...old, id: String(1000 + Number(cursor.slice(5)) * 50 + n), memo_text: "別のメモ" })) })
      return delayed ? pending.promise : jsonResponse({ memos: [old, { ...old, id: "79", memo_text: "他の記録" }] })
    }
  })
  await waitForMemoUI(f, () => f.container.textContent.includes("旧本文の秘密"))
  assert.match(f.container.textContent, /旧本文の秘密/)
  assert.match(JSON.stringify(await savedViews()), /旧本文の秘密/)
  let failed = false
  if (scenario === "write failure") {
    const store = req("fake-indexeddb").IDBObjectStore.prototype
    const put = store.put
    store.put = function(value, ...args) {
      if (value.record?.locked && !failed) {
        failed = true
        throw new DOMException("quota", "QuotaExceededError")
      }
      return put.call(this, value, ...args)
    }
    t.after(() => { store.put = put })
  }
  delayed = true
  const page = fetchQuickMemoPage("owner-a", "", "old-cursor", new AbortController().signal)
  await f.flush()
  await searchAndWait(f, "施錠後")
  assert.match(f.container.textContent, /施錠後の名前/)
  if (scenario === "write failure") assert.equal(failed, true)
  if (scenario === "eviction") {
    for (let i = 0; i < 4; i++) await fetchQuickMemoPage("owner-a", "", `bulk-${i}`, new AbortController().signal)
    assert.equal((await savedViews()).filter(row => row.record).length, 200)
  }
  const before = await savedViews()
  pending.resolve(jsonResponse({ memos: [old] }))
  const late = await page
  for (const views of [before, await savedViews()]) {
    assert.doesNotMatch(JSON.stringify(views), /旧本文|private-cursor|old-cursor/)
    assert.ok(views.every(row => !row.key.includes("施錠後")))
    if (scenario !== "normal") continue
    assert.deepEqual(views.find(row => row.record?.id === "78")?.record, {
      id: "78", locked: true, protection_enabled: true, protection_label: "施錠後の名前",
    })
  }
  assert.doesNotMatch(JSON.stringify(late), /旧本文/)
  offline = true
  await searchAndWait(f, "旧本文")
  assert.doesNotMatch(f.container.textContent, /旧本文の秘密/)
  assert.match(f.container.textContent, /オフライン/)
  if (scenario !== "normal") return
  await searchAndWait(f, "施錠後")
  assert.match(f.container.textContent, /施錠後の名前/)
}

const originalMemo = { id: "501", memo_text: "一覧の旧本文", status: "stored", created_at: "2026-12-27T01:00:00Z" }

test("opening a dialog after a silent session switch invalidates the older page", async t => {
  const f = await fixture(t, s => {
    s.memosPage = true
    s.beforeRequest = async () => jsonResponse({ memos: s.owner === "owner-a" ? [originalMemo] : [] })
  })
  await f.fill("Aの下書き")
  f.state.owner = "owner-b"
  await f.click("共通メモ入口")
  await f.flush()
  assert.doesNotMatch(f.container.textContent, /一覧の旧本文|Aの下書き/)
  for (const input of f.container.querySelectorAll("textarea")) assert.equal(input.value, "")
})

async function fillDialog(dialog, text) {
  const input = dialog.querySelector("textarea")
  await act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value").set.call(input, text)
    input.dispatchEvent(new win.Event("input", { bubbles: true }))
  })
}

for (const action of ["search", "save", "offline", "queued"]) {
  test(`a late account notification clears both open memo surfaces on ${action}`, async t => {
    const pending = pendingResponse()
    const sent = []
    const f = await fixture(t, s => {
      s.memosPage = true
      s.indexed = true
      s.beforeRequest = async (url, init) => {
        if (!init.body) return jsonResponse({ memos: s.owner === "owner-a" ? [originalMemo] : [] })
        sent.push(s.owner)
        if (action === "queued") {
          await pending.promise
          throw new TypeError("Failed to fetch")
        }
      }
    })
    await f.fill("Aの下書き")
    await f.click("共通メモ入口")
    const dialog = f.container.querySelector('[role="dialog"]')
    await fillDialog(dialog, "Aの共通メモ")
    if (action !== "queued") f.state.owner = "owner-b"
    if (action === "offline") {
      Object.defineProperty(navigator, "onLine", { configurable: true, value: false })
      t.after(() => { delete navigator.onLine })
    }
    if (action === "search") await typeSearch({ container: dialog }, "Aの検索")
    else await act(async () => [...dialog.querySelectorAll("button")].find(b => b.textContent.trim() === "保存する").click())
    if (action === "queued") {
      await f.flush()
      await fillDialog(dialog, "Aの次の入力")
      f.state.owner = "owner-b"
      await act(async () => pending.resolve())
    }
    await waitForMemoUI(f, () => !f.container.querySelector('[role="dialog"]'))
    assert.deepEqual(sent, action === "queued" ? ["owner-a"] : [])
    assert.equal((await listOutbox("owner-a")).length, action === "queued" ? 1 : 0)
    assert.deepEqual(await listOutbox("owner-b"), [])
    assert.doesNotMatch(f.container.textContent, /一覧の旧本文|送信待ち/)
    for (const input of f.container.querySelectorAll("textarea,input")) assert.doesNotMatch(input.value, /Aの/)
    assert.equal(f.container.querySelector('[role="dialog"]'), null)
  })
}

for (const reading of [false, true]) {
  test(`quick memo protection also removes the underlying ${reading ? "open body" : "list button"}`, async t => {
    const f = await fixture(t, s => {
      s.memosPage = true
      s.indexed = true
      s.beforeRequest = async url => delayedMemoResponse({ memos: [url.pathname.endsWith("/search") ?
        { ...originalMemo, protection_enabled: true, locked: true, protection_label: "施錠済み", memo_text: "施錠済み" } : originalMemo] })
    })
    const open = () => [...f.container.querySelectorAll("button")].find(b => b.textContent.includes("一覧の旧本文"))
    await waitForMemoUI(f, open)
    assert.ok(open())
    if (reading) await act(async () => open().click())
    await f.click("共通メモ入口")
    const dialog = f.container.querySelector('[role="dialog"]')
    await typeSearch({ container: dialog }, "施錠")
    await waitForMemoUI(f, () => dialog.textContent.includes("施錠済み"))
    assert.match(dialog.textContent, /施錠済み/)
    await act(async () => dialog.querySelector('button[aria-label="閉じる"]').click())
    assert.doesNotMatch(f.container.textContent, /一覧の旧本文/)
    assert.equal(open(), undefined)
    assert.doesNotMatch(JSON.stringify(await savedViews()), /一覧の旧本文/)
  })
}

for (const searching of [false, true]) {
  test(`storage failure on memo ${searching ? "search" : "list"} shows retry instead of an empty result`, async t => {
    let unavailable = !searching
    let empty = false
    const f = await fixture(t, s => {
      s.memosPage = true
      s.indexed = true
      const factory = req("fake-indexeddb").IDBFactory.prototype
      const open = factory.open
      t.mock.method(factory, "open", function(...args) {
        if (unavailable) throw new DOMException("storage unavailable", "UnknownError")
        return open.apply(this, args)
      })
      s.beforeRequest = async () => delayedMemoResponse({ memos: empty ? [] : [originalMemo] })
    })
    if (searching) {
      await waitForMemoUI(f, () => f.container.textContent.includes(originalMemo.memo_text))
      unavailable = true
      await searchAndWait(f, "一覧")
    }
    await waitForMemoUI(f, () => [...f.container.querySelectorAll("button")].some(button => button.textContent.trim() === "もう一度試す"))
    assert.doesNotMatch(f.container.textContent, /まだメモはありません|一致するメモはありません|一覧の旧本文/)
    assert.match(f.container.textContent, /もう一度試す/)
    unavailable = false
    await f.click("もう一度試す")
    await waitForMemoUI(f, () => f.container.textContent.includes(originalMemo.memo_text))
    assert.match(f.container.textContent, /一覧の旧本文/)
    empty = true
    if (searching) await typeSearch(f, "一致しない語")
    else await act(async () => { win.dispatchEvent(new win.Event("renote-outbox-flushed")) })
    await waitForMemoUI(f, () => /一致するメモはありません|まだメモはありません/.test(f.container.textContent))
    assert.match(f.container.textContent, searching ? /一致するメモはありません/ : /まだメモはありません/)
    assert.doesNotMatch(f.container.textContent, /もう一度試す/)
  })
}

for (const queued of [false, true]) {
  test(`memo list retains the next draft during a pending save (queued=${queued})`, async t => {
    const pending = pendingResponse()
    let writes = 0
    const f = await fixture(t, s => {
      s.memosPage = true
      s.indexed = true
      s.beforeRequest = async (_url, init) => {
        if (init.method !== "POST") return jsonResponse({ memos: [] })
        writes++
        await pending.promise
        if (queued) throw new TypeError("Failed to fetch")
        return jsonResponse({ memo: originalMemo })
      }
    })
    await f.fill("最初のメモ")
    await f.click("保存する")
    await f.fill("次のメモ")
    await act(async () => pending.resolve())
    await f.flush()
    assert.equal(writes, 1)
    assert.equal((await listOutbox("owner-a")).length, queued ? 1 : 0)
    assert.equal(f.container.querySelector("textarea").value, "次のメモ")
  })
}
