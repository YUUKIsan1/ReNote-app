import assert from "node:assert/strict"
import { after, test } from "node:test"
import { createRequire } from "node:module"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const frontend = fileURLToPath(new URL("../../../", import.meta.url))
const req = createRequire(join(frontend, "package.json"))
const { build, stop } = req("esbuild"), { Window } = req("happy-dom")
const dir = mkdtempSync(join(tmpdir(), "renote-document-popup-"))
const mocks = {
  "next/link": "import React from 'react';export default function Link({children,prefetch,...p}){return React.createElement('a',p,children)}",
  "next/dynamic": "import React from 'react';export default function dynamic(load){let C;return function Dynamic(props){const [,set]=React.useState(0);React.useEffect(()=>{if(!C)void load().then(value=>{C=value;set(1)})},[]);return C?React.createElement(C,props):null}}",
  "next/navigation": "import{useSyncExternalStore}from'react';const n=()=>globalThis.__popup;const use=f=>useSyncExternalStore(cb=>{n().subs.add(cb);return()=>n().subs.delete(cb)},f);const router={push:h=>n().go('push',h),replace:h=>n().go('replace',h),refresh(){}};export const useRouter=()=>router;export const usePathname=()=>use(()=>location.pathname);export const useSearchParams=()=>new URLSearchParams(use(()=>location.search))",
  "@/lib/bot/passkey-totp": "export const prepareBotTotp=async()=>({mode:'verify',factorId:'sample'});export const verifyBotTotp=async()=>({dispose(){}})",
  "@/lib/api/client": "export const invalidateBrowserSessionCache=()=>{};export class ApiException extends Error{constructor(status,error){super(error.message);this.status=status;this.error=error}};export const apiFetch=(p,i)=>globalThis.__popup.api(p,i);export const apiFetchForOwner=(p,o,i)=>globalThis.__popup.api(p,i);export const readFreshBrowserSessionUserId=async()=>'fixture-owner'",
  "@/lib/supabase/client": "export const createSupabaseBrowserClient=()=>({auth:{onAuthStateChange(){return{data:{subscription:{unsubscribe(){}}}}}}})",
  "@/components/tasks/TaskDetailClient": "export const TaskDetailClient=()=>'タスクの内容'",
  "@/components/bot/BotRequestPanel": "export const BotRequestPanel=()=>null",
  "@/components/sheets/SheetBotRequests": "export const SheetBotRequests=()=>null",
  "@/components/markdown/MarkdownContent": "import React from'react';export const MarkdownContent=({markdown})=>React.createElement('div',null,markdown)",
  "@/hooks/useDocumentWikiLinks": "export const useDocumentWikiLinks=()=>undefined",
  "@/lib/pwa/online-status": "export const useIsOffline=()=>false",
  "@/components/reading/ReadingMode": "export const ReadingToc=()=>null;export const useReadingChrome=()=>{}",
  "@/components/common/ConfirmDialogProvider": "export const useConfirmDialog=()=>globalThis.__popup.confirm",
  "@/components/documents/DocumentRemainingTasksPanel": "import React from'react';export const DocumentRemainingTasksPanel=()=>React.createElement('a',{href:'/tasks/31'},'残りの作業')",
  "@/components/documents/SlidePreview": "export const SlidePreview=()=>null",
  "@/components/projects/ProjectShell": "export const ProjectShell=({children})=>children;export const OutcomeLine=()=>null",
  "@/lib/api/tasks": "export const TASKS_CHANGED_EVENT='tasks-changed';export const fetchTask=async()=>null",
  "@/lib/api/projects": "export const fetchProjects=async()=>[{id:'41',name:'元の所属'},{id:'42',name:'移動先'}];export const fetchProject=async id=>({id,name:'プロジェクト',document_count:1});export const fetchProjectTasks=async id=>({project:{id},tasks:[]});export const updateProject=async()=>{}",
  "@/lib/api/notion-integration": "export const fetchNotionConnection=async()=>null;export const pushNotionDocument=fetchNotionConnection",
  "@/lib/last-visited": "export const dropVisitedEntity=()=>{};export const recordEntityVisit=(...args)=>globalThis.__popup.visits.push(args)",
  "@/lib/product-events": "export const trackProjectRevisited=()=>{}",
}
await build({ absWorkingDir: frontend, outfile: join(dir, "fixture.cjs"), platform: "node", format: "cjs", bundle: true, logLevel: "silent",
  stdin: { resolveDir: frontend, loader: "tsx", contents: `export{act,createElement}from'react';export{createRoot}from'react-dom/client';export{TaskPopupProvider}from'./src/components/tasks/TaskPopupProvider';export{DocumentsClient}from'./src/components/documents/DocumentsClient';export{setPopStateGuard,dispatchPopStateGuard,hasPopStateGuard}from'@/lib/navigation/history-guard'
    export { ProjectDocumentsClient } from './src/components/projects/ProjectDocumentsClient'
    export { ProjectOverviewClient } from './src/components/projects/ProjectOverviewClient'` },
  plugins: [{ name: "document-popup-boundaries", setup(b) {
    b.onResolve({ filter: /^(react|react-dom)(\/.*)?$/ }, a => ({ path: req.resolve(a.path), external: true }))
    b.onResolve({ filter: /.*/ }, a => Object.hasOwn(mocks, a.path) ? { path: a.path, namespace: "mock" } : undefined)
    b.onLoad({ filter: /.*/, namespace: "mock" }, a => ({ contents: mocks[a.path], loader: "js", resolveDir: frontend }))
  } }] })

const win = new Window({ url: "https://app.example/documents" })
for (const name of ["document", "navigator", "HTMLElement", "HTMLInputElement", "HTMLTextAreaElement", "Element", "Node", "Event", "CustomEvent", "KeyboardEvent", "MouseEvent", "history", "location", "sessionStorage", "localStorage"]) Object.defineProperty(globalThis, name, { configurable: true, value: win[name] })
Object.defineProperty(globalThis, "window", { configurable: true, value: win })
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const { act, createElement, createRoot, TaskPopupProvider, DocumentsClient, ProjectDocumentsClient, ProjectOverviewClient, setPopStateGuard, dispatchPopStateGuard, hasPopStateGuard } = req(join(dir, "fixture.cjs"))
after(() => { stop(); win.happyDOM.close(); rmSync(dir, { recursive: true, force: true }) })

const cell = (n: number) => `00000000-0000-4000-8000-00000000000${n}`
async function fixture(t, { path = "/documents", confirm = false, projectView = "" } = {}) {
  localStorage.clear(); sessionStorage.clear(); setPopStateGuard(null)
  win.history.replaceState({}, "", path)
  const doc = (id: string, title: string, extra = {}) => ({ id, title, document_type: "draft", document_kind: "knowledge", post_format: "article", body: "保存済み本文", excerpt: "保存済み本文", generated_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z", project: null, source_task: null, external_source: null, external_id: null, content_format: "page", ...extra })
  const s = {
    visits: [] as string[][],
    docs: projectView ? [doc("1", "資料", { project: { id: "41" } })] : [doc("1", "合成の資料"), doc("2", "別の資料"), doc("3", "合成の表", { content_format: "sheet" })],
    sheet: { revision: 1, data: { version: 1, columns: [{ id: cell(1), name: "項目", type: "text", role: "title" }], rows: [{ id: cell(2), cells: { [cell(1)]: "最初の行" } }] } },
    subs: new Set<() => void>(), moves: [] as string[], writes: [] as { method: string; path: string; body: unknown }[],
    confirms: [] as string[], answer: confirm, failSheet: false, failList: false,
    confirm: async (options: { title: string }) => { s.confirms.push(options.title); return s.answer },
    go(kind: string, href: string) { s.moves.push(`${kind} ${href}`); win.history[`${kind}State`]({}, "", href); s.subs.forEach(cb => cb()) },
    async api(path: string, init: { method?: string; body?: string } = {}) {
      const id = path.match(/^\/api\/v1\/documents\/(\d+)/)?.[1], method = init.method ?? "GET"
      if (!id && s.failList && !path.includes("capabilities")) throw Error("一覧を取得できません")
      if (!id) return path.includes("capabilities") ? { sheet_capabilities: { enabled: true } } : { documents: s.docs.map(d => ({ ...d })), next_cursor: null }
      const found = s.docs.find(d => d.id === id)
      if (!found) throw Error("not found")
      if (method === "GET" && path === `/api/v1/documents/${id}/revisions`) return { revisions: [] }
      if (method !== "GET") s.writes.push({ method, path, body: init.body && JSON.parse(init.body) })
      if (method === "DELETE") { s.docs = s.docs.filter(d => d !== found); return undefined }
      if (method === "PATCH") {
        const input = JSON.parse(init.body!).document
        if (input.sheet) {
          if (s.failSheet) throw Error("保存できません")
          s.sheet = { revision: s.sheet.revision + 1, data: input.sheet }
          return { document: { ...found }, sheet: s.sheet }
        }
        Object.assign(found, input.title ? { title: input.title, body: input.excerpt } : {})
        if (input.project_id) found.project = { id: input.project_id }
      }
      return { document: { ...found }, sheet: s.sheet }
    },
  }
  globalThis.__popup = s
  const container = document.createElement("div"); document.body.append(container)
  const root = createRoot(container)
  const flush = (ms = 20) => act(async () => new Promise(r => setTimeout(r, ms)))
  const ProjectPage = projectView === "overview" ? ProjectOverviewClient : ProjectDocumentsClient
  const page = projectView ? createElement(ProjectPage, { projectId: "41" }) : createElement(DocumentsClient)
  await act(async () => root.render(createElement(TaskPopupProvider, null, page)))
  await flush()
  t.after(async () => { await act(async () => root.unmount()); container.remove(); setPopStateGuard(null) })
  const dialog = () => container.querySelector('[role="dialog"]')
  const press = async (element: Element | null | undefined, init = {}) => {
    assert.ok(element, "control exists")
    const event = new win.MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...init })
    await act(async () => { element.dispatchEvent(event) }); await flush(); return event
  }
  const button = (label: string) => [...dialog()!.querySelectorAll("button,summary")].find(b => b.textContent!.trim() === label || b.getAttribute("aria-label") === label)
  const link = (href: string, scope: Element = container) => scope.querySelector(`a[href="${href}"]`)
  const fill = async (element: Element, value: string) => { await act(async () => { Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")!.set!.call(element, value); element.dispatchEvent(new win.Event("input", { bubbles: true })) }) }
  const key = async (name: string) => { await act(async () => { (document.activeElement ?? document.body).dispatchEvent(new win.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true })) }); await flush() }
  const here = () => location.pathname + location.search
  const title = () => dialog()!.querySelector<HTMLInputElement>('input[placeholder="無題"]')
  const startEdit = async () => { await press(link("/documents/1")); await press(link("/documents/1/edit", dialog()!)); assert.ok(title()) }
  return { s, container, dialog, press, button, link, fill, key, here, title, flush, startEdit }
}

test("a Document link opens a popup over the list; close returns to the same list", async t => {
  const f = await fixture(t, { path: "/documents?view=mine" })
  const event = await f.press(f.link("/documents/1"))
  assert.equal(event.defaultPrevented, true)
  assert.equal(f.here(), "/documents?view=mine&doc=1")
  assert.equal(f.dialog()!.getAttribute("aria-label"), "ドキュメント詳細")
  assert.match(f.dialog()!.textContent!, /保存済み本文/)
  assert.equal(f.dialog()!.querySelector("main"), null)
  assert.equal(f.link("/documents", f.dialog()!), null, "no page-level back link")
  await f.press(f.button("閉じる"))
  assert.equal(f.dialog(), null)
  assert.equal(f.here(), "/documents?view=mine")
})

for (const projectView of ["documents", "overview"]) {
  const path = `/projects/41?view=${projectView}`
  const href = "/documents/1?project_id=41"
  test(`project ${projectView} opens a matching document directly and closes back to the same view`, async t => {
    const f = await fixture(t, { path, projectView })
    await f.press(f.link(href))
    assert.equal(f.here(), path + "&doc=1&doc_project=41")
    assert.match(f.dialog()!.textContent!, /保存済み本文/)
    assert.ok(f.link("/documents/1/edit?project_id=41", f.dialog()!))
    assert.deepEqual(f.s.visits, [["41", "document", "1"]])
    await f.press(f.button("閉じる"))
    assert.equal(f.here(), path)
    assert.ok(!f.dialog())
  })
  for (const [mismatch, patch] of [["project", { project: { id: "42" } }], ["document", { id: "99" }]] as const) {
    test(`project ${projectView} rejects a stale card with a different ${mismatch} and refreshes the list`, async t => {
      const f = await fixture(t, { path, projectView })
      const api = f.s.api
      const moved = { ...f.s.docs[0], ...patch, body: "移動後の本文" }
      f.s.docs = [{ ...f.s.docs[0], id: "2", title: "別の資料" }]
      f.s.api = async (url, init) => url === "/api/v1/documents/1" ? { document: moved } : api(url, init)
      await f.press(f.link(href))
      assert.doesNotMatch(f.dialog()!.textContent!, /移動後の本文/)
      assert.ok(!f.dialog()!.querySelector('a[href*="/edit"]'))
      assert.deepEqual(f.s.visits, [])
      await f.press(f.button("一覧に戻って更新"))
      assert.equal(f.here(), path)
      assert.ok(!f.dialog())
      assert.ok(!f.link(href))
      assert.ok(f.link("/documents/2?project_id=41"))
    })
  }
}

test("editing rechecks the project if the document moved after opening the detail", async t => {
  const path = "/projects/41?view=documents"
  const f = await fixture(t, { path, projectView: "documents" })
  const card = "/documents/1?project_id=41"
  await f.press(f.link(card))
  assert.match(f.dialog()!.textContent!, /保存済み本文/)
  Object.assign(f.s.docs[0], { project: { id: "42" }, body: "移動後の本文", excerpt: "移動後の本文" })
  await f.press(f.dialog()!.querySelector('a[href^="/documents/1/edit"]'))
  assert.ok(!f.dialog()!.querySelector("input, textarea"), "a moved document must not populate the editor")
  assert.doesNotMatch(f.dialog()!.textContent!, /移動後の本文/)
  await f.press(f.button("一覧に戻って更新"))
  assert.equal(f.here(), path)
  assert.ok(!f.dialog())
  assert.ok(!f.link(card))
  assert.deepEqual(f.s.writes, [])
})

test("a failed project recheck cannot leave a blank editor with a save button", async t => {
  const path = "/projects/41?view=documents"
  const f = await fixture(t, { path, projectView: "documents" })
  await f.press(f.link("/documents/1?project_id=41"))
  f.s.docs = []
  await f.press(f.link("/documents/1/edit?project_id=41", f.dialog()!))
  assert.ok(!f.dialog()!.querySelector("form"))
  await f.press(f.button("一覧に戻って更新"))
  assert.equal(f.here(), path)
  assert.deepEqual(f.s.writes, [])
})

test("saving a move out of a project closes the detail and refreshes the original list", async t => {
  const path = "/projects/41?view=documents"
  const f = await fixture(t, { path, projectView: "documents" })
  await f.press(f.link("/documents/1?project_id=41"))
  await f.press(f.link("/documents/1/edit?project_id=41", f.dialog()!))
  const project = f.dialog()!.querySelector('option[value="42"]')!.closest("select")!
  await act(async () => {
    project.value = "42"
    project.dispatchEvent(new win.Event("change", { bubbles: true }))
  })
  await f.press(f.button("保存"))
  assert.equal(f.s.writes.length, 1)
  assert.equal(f.s.docs[0].project.id, "42")
  assert.equal(f.here(), path)
  assert.ok(!f.dialog())
  assert.ok(!f.link("/documents/1?project_id=41"))
})

test("a failed list refresh after saving keeps the shown list and offers a retry", async t => {
  const f = await fixture(t)
  await f.startEdit()
  await f.fill(f.title()!, "直した資料")
  f.s.failList = true
  await f.press(f.button("保存"))
  await f.press(f.button("閉じる"))
  assert.ok(f.link("/documents/2"), "the previous list stays")
  const alert = f.container.querySelector('[role="alert"]')
  assert.match(alert?.textContent ?? "", /一覧を更新できませんでした/)
  f.s.failList = false
  await f.press(alert!.querySelector("button"))
  assert.equal(f.container.querySelector('[role="alert"]'), null)
  assert.match(f.link("/documents/1")!.textContent!, /直した資料/)
})

test("modified clicks and unsaved input on the page are left alone", async t => {
  const f = await fixture(t)
  assert.equal((await f.press(f.link("/documents/1"), { metaKey: true })).defaultPrevented, false)
  setPopStateGuard(() => {})
  assert.equal((await f.press(f.link("/documents/1"))).defaultPrevented, false)
  assert.deepEqual(f.s.moves, [])
})

test("editing saves inside the popup, returns to the detail and refreshes the list", async t => {
  const f = await fixture(t)
  await f.startEdit()
  assert.equal(f.here(), "/documents?doc=1", "editing does not leave the page")
  assert.ok(f.dialog()!.contains(document.activeElement))
  const entries = win.history.length
  await f.fill(f.title()!, "直した資料")
  assert.equal(win.history.length, entries, "the popup editor adds no history entry")
  await act(async () => f.dialog()!.querySelector("form")!.requestSubmit()); await f.flush()
  assert.equal(f.title(), null)
  assert.equal(f.dialog()!.querySelector("h1")!.textContent, "直した資料")
  assert.equal(document.activeElement, f.dialog()!.querySelector("h1"))
  assert.equal(hasPopStateGuard(), false)
  assert.deepEqual(f.s.moves, ["push /documents?doc=1"])
  await f.press(f.button("閉じる"))
  assert.match(f.container.textContent!, /直した資料/)
  assert.deepEqual(f.s.confirms, [], "saved input needs no confirmation")
})

test("closing, Escape and returning to the detail all confirm unsaved input", async t => {
  const f = await fixture(t)
  await f.startEdit()
  await f.fill(f.title()!, "書きかけ")
  await f.press(f.button("閉じる"))
  await f.key("Escape")
  await f.press(f.button("詳細に戻る"))
  assert.equal(f.s.confirms.length, 3)
  assert.equal(f.title()!.value, "書きかけ")
  f.s.answer = true
  await f.press(f.button("詳細に戻る"))
  assert.equal(f.title(), null)
  assert.ok(f.dialog())
  assert.equal(f.s.writes.length, 0)
  await f.press(f.link("/documents/1/edit", f.dialog()!))
  assert.match(f.dialog()!.textContent!, /復元/, "the kept draft is offered again")
})

test("browser Back with unsaved input stays in the editor unless confirmed", async t => {
  const f = await fixture(t)
  await f.startEdit()
  await f.fill(f.title()!, "書きかけ")
  let forwards = 0, asked = 0, answer = false
  const originalForward = win.history.forward, originalConfirm = win.confirm
  win.history.forward = () => { forwards++ }; win.confirm = () => { asked++; return answer }
  t.after(() => { win.history.forward = originalForward; win.confirm = originalConfirm })
  const back = () => { win.history.replaceState({}, "", "/documents"); const event = new win.Event("popstate"); let stopped = false; event.stopImmediatePropagation = () => { stopped = true }; dispatchPopStateGuard(event); return stopped }
  assert.equal(back(), true)
  assert.deepEqual([asked, forwards], [1, 1])
  win.history.replaceState({}, "", "/documents?doc=1"); dispatchPopStateGuard(new win.Event("popstate"))
  assert.equal(asked, 1, "the restoring step does not ask again")
  answer = true
  assert.equal(back(), false)
})

test("links inside the popup confirm first, then switch popup or leave for the page", async t => {
  const f = await fixture(t)
  await f.press(f.link("/documents/1"))
  await f.press(f.link("/tasks/31", f.dialog()!))
  assert.equal(f.here(), "/documents?task=31")
  assert.equal(f.dialog()!.getAttribute("aria-label"), "タスク詳細")
  await f.press(f.button("閉じる"))
  await f.startEdit()
  await f.fill(f.title()!, "書きかけ")
  const inner = document.createElement("a"); inner.href = "/documents/2"; f.dialog()!.querySelector("[data-popup-links]")!.append(inner)
  await f.press(inner)
  assert.equal(f.here(), "/documents?doc=1")
  assert.equal(f.s.confirms.length, 1)
  f.s.answer = true
  await f.press(inner)
  assert.equal(f.here(), "/documents?doc=2")
  assert.match(f.dialog()!.textContent!, /別の資料/)
})

test("a WebKit tap can open revision history even when the summary loses focus before click", async t => {
  const f = await fixture(t)
  await f.press(f.link("/documents/1"))
  const menu = f.dialog()!.querySelector("details")!
  const summary = menu.querySelector("summary")!
  await f.press(summary)
  summary.focus()
  const history = f.button("変更履歴")!
  history.dispatchEvent(new win.MouseEvent("mousedown", { bubbles: true }))
  summary.blur()
  assert.equal(menu.open, true, "the tapped button must stay visible until click")
  await f.press(history)
  assert.match(f.dialog()!.textContent!, /まだ変更履歴はありません/)
  await f.press(f.button("ドキュメントに戻る"))
  assert.match(f.dialog()!.textContent!, /保存済み本文/)
  assert.deepEqual(f.s.writes, [])
})

test("the actions menu closes on outside focus or pointer input without closing the popup", async t => {
  const f = await fixture(t)
  await f.press(f.link("/documents/1"))
  const menu = f.dialog()!.querySelector("details")!
  const outside = f.button("閉じる")!
  menu.open = true
  f.button("変更履歴")!.focus()
  assert.equal(menu.open, true)
  outside.focus()
  assert.equal(menu.open, false)
  menu.open = true
  outside.dispatchEvent(new win.PointerEvent("pointerdown", { bubbles: true }))
  assert.equal(menu.open, false)
  assert.ok(f.dialog())
})

test("Escape closes an open actions menu before the popup, and delete closes the popup", async t => {
  const f = await fixture(t, { confirm: true })
  await f.press(f.link("/documents/2"))
  const menu = f.dialog()!.querySelector("details")!
  menu.open = true
  await f.key("Escape")
  assert.equal(menu.open, false)
  assert.ok(f.dialog())
  await f.press(f.button("削除"))
  assert.equal(f.s.writes[0].method, "DELETE")
  assert.equal(f.dialog(), null)
  assert.equal(f.here(), "/documents")
  assert.equal(f.link("/documents/2"), null, "the list no longer shows it")
})

test("closing a sheet finishes its autosave, and asks only when saving fails", async t => {
  const f = await fixture(t)
  await f.press(f.link("/documents/3"))
  const input = () => [...f.dialog()!.querySelectorAll<HTMLInputElement>("table input")].find(i => i.type === "text")!
  await f.fill(input(), "直した行")
  await f.press(f.button("閉じる")); await f.flush(150)
  assert.equal(f.dialog(), null)
  assert.equal(f.s.sheet.data.rows[0].cells[cell(1)], "直した行")
  assert.deepEqual(f.s.confirms, [])
  f.s.failSheet = true
  await f.press(f.link("/documents/3"))
  await f.fill(input(), "保存できない行")
  await f.press(f.button("閉じる")); await f.flush(150)
  assert.ok(f.dialog())
  assert.deepEqual(f.s.confirms, ["保存せずに閉じますか？"])
})
