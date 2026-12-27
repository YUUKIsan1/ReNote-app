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
const directory = mkdtempSync(join(tmpdir(), "renote-project-list-"))
const outfile = join(directory, "fixture.cjs")
const mocks = {
  "next/link": "import React from 'react';export default function Link({children,href,...props}){return React.createElement('a',{...props,href,onClick:e=>{e.preventDefault();globalThis.__listFixture.navigate(href)}},children)}",
  "next/navigation": "export const useSearchParams=()=>globalThis.__listFixture.params;export const useRouter=()=>({push:href=>globalThis.__listFixture.pushes.push(href)})",
  "@/lib/api/client": "export const apiFetch=(...args)=>globalThis.__listFixture.request(...args);export const apiFetchForOwner=(path,_owner,init)=>globalThis.__listFixture.request(path,init);export const readFreshBrowserSessionUserId=async()=>'fixture-owner';export class ApiException extends Error{};export const readPersistedBrowserSessionUserId=readFreshBrowserSessionUserId;export const isSessionMismatchError=()=>false;",
}
await build({
  absWorkingDir: frontend, outfile, platform: "node", format: "cjs", bundle: true, logLevel: "silent",
  stdin: { contents: "export{act,createElement}from'react';export{createRoot}from'react-dom/client';export{ProjectHomeClient}from'./src/components/projects/ProjectHomeClient';export{deleteProject}from'./src/lib/api/projects';export{clearDeletedProjects}from'./src/lib/projects/deleted-projects';export{clearCreatedProjects}from'./src/lib/projects/created-projects'", resolveDir: frontend, loader: "tsx" },
  plugins: [{ name: "project-list-boundaries", setup(b) {
    b.onResolve({ filter: /^(?:react|react-dom)(?:\/.*)?$/ }, a => ({ path: req.resolve(a.path), external: true }))
    b.onResolve({ filter: /.*/ }, a => Object.hasOwn(mocks, a.path) ? { path: a.path, namespace: "mock" } : undefined)
    b.onLoad({ filter: /.*/, namespace: "mock" }, a => ({ contents: mocks[a.path], loader: "js", resolveDir: frontend }))
  } }],
})
const win = new Window({ url: "https://app.example/projects" })
for (const name of ["document", "navigator", "HTMLElement", "Element", "Node", "Event", "MouseEvent"])
  Object.defineProperty(globalThis, name, { configurable: true, value: win[name] })
Object.defineProperty(globalThis, "window", { configurable: true, value: win })
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const { act, createElement, createRoot, ProjectHomeClient, deleteProject, clearDeletedProjects, clearCreatedProjects } = createRequire(import.meta.url)(outfile)
after(() => { stop(); win.happyDOM.close(); rmSync(directory, { recursive: true, force: true }) })
const sample = (id, name, total, completed, date = null) => ({ id, name, total_task_count: total, completed_task_count: completed, nearest_scheduled_at: date })
const samples = () => [sample("41", "SNS運用", 6, 2, "2026-11-23T03:00:00Z"), sample("42", "公開を終える", 2, 2), sample("43", "TaskのないProject", 0, 0)]
async function fixture(t, setup = () => {}) {
  clearDeletedProjects(win.sessionStorage)
  clearCreatedProjects(win.sessionStorage)
  const state = { params: new URLSearchParams(), pushes: [], calls: [], projects: samples(),
    respond: async (path, init) => init?.method === "POST" ? { project: { id: "99" } } : { projects: state.projects },
    request: async (path, init) => { state.calls.push({ path, init }); return state.respond(path, init) },
  }
  setup(state)
  globalThis.__listFixture = state
  const container = document.createElement("div"); document.body.append(container)
  const root = createRoot(container)
  const render = () => root.render(createElement(ProjectHomeClient))
  state.navigate = href => { state.params = new URL(href, "https://app.example").searchParams; render() }
  await act(async () => render())
  t.after(async () => { await act(() => root.unmount()); container.remove() })
  const click = async (selector) => { const element = container.querySelector(selector); assert.ok(element, selector); await act(async () => element.click()) }
  return { state, container, click, navigate: async href => { await act(async () => state.navigate(href)) } }
}

test("direct create renders immediately without requesting the unrelated Project list", async t => {
  const f = await fixture(t, state => { state.params = new URLSearchParams("view=create") })
  assert.equal(f.container.querySelector("h1")?.textContent, "プロジェクトを作成")
  assert.equal(f.container.querySelector("input")?.value, "")
  assert.equal(f.state.calls.length, 0)
  await f.navigate("/projects?view=list")
  assert.equal(f.state.calls.length, 1)
  assert.equal(f.container.querySelector("h1")?.textContent, "プロジェクト")
})

test("created Project appears on returning from detail even when the list response still omits it", async t => {
  const created = sample("99", "作成したProject", 0, 0)
  const f = await fixture(t, state => {
    state.respond = async (path, init) => init?.method === "POST" || path === "/api/v1/projects/99"
      ? { project: created } : { projects: samples() }
  })
  await f.navigate("/projects?view=create")
  const input = f.container.querySelector("input")
  await act(() => { Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value").set.call(input, created.name); input.dispatchEvent(new win.Event("input", { bubbles: true })) })
  await f.click('button[type="submit"]')
  assert.equal(f.state.pushes.at(-1), "/projects/99")
  await f.navigate("/projects?view=list")
  assert.ok(f.container.querySelector('a[href="/projects/99?view=overview"]'))
  assert.match(f.container.textContent, /作成したProject/)
  assert.equal(f.state.calls.filter(call => call.path === "/api/v1/projects/99").length, 1)
})

test("browser back refreshes a preserved Project list", async t => {
  const f = await fixture(t, state => { state.projects = [] })
  f.state.projects = [sample("99", "戻ると表示されるProject", 0, 0)]
  await act(async () => window.dispatchEvent(new Event("popstate")))
  assert.ok(f.container.querySelector('a[href="/projects/99?view=overview"]'))
})

test("opening create during a slow list request preserves typed input when that request succeeds or fails", async t => {
  for (const fail of [false, true]) {
    let finish
    const response = new Promise((resolve, reject) => { finish = () => fail ? reject(Error("list unavailable")) : resolve({ projects: samples() }) })
    const f = await fixture(t, state => { state.respond = () => response })
    t.after(() => finish())
    assert.equal(f.container.querySelector("input"), null)
    await f.navigate("/projects?view=create")
    const input = f.container.querySelector("input")
    assert.ok(input, "creation must not wait for the pending list response")
    await act(() => { Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value").set.call(input, "入力中のProject"); input.dispatchEvent(new win.Event("input", { bubbles: true })) })
    await act(async () => finish())
    assert.equal(f.container.querySelector("input"), input, "list completion must not replace the create form")
    assert.equal(input.value, "入力中のProject")
    assert.doesNotMatch(f.container.textContent, /プロジェクトを読み込めませんでした/)
  }
})

test("list defaults and legacy view=list show exact progress, deadlines only when present, and completed titles", async t => {
  const f = await fixture(t)
  assert.equal(f.container.querySelector("h1").textContent, "プロジェクト")
  assert.ok(f.container.querySelector('[aria-label="3件"]'))
  assert.equal(f.container.querySelector('nav a[aria-current="page"]').textContent, "リスト")
  assert.equal(f.container.querySelectorAll('a[href*="view=overview"]').length, 3)
  const first = f.container.querySelector('a[href="/projects/41?view=overview"]')
  assert.match(first.textContent, /進行中.*2\/6 完了/s)
  assert.equal(first.querySelector('[role="progressbar"]').getAttribute("aria-valuenow"), "33")
  assert.match(first.querySelector("time").textContent, /2026\/11\/23/)
  assert.equal(f.container.querySelectorAll("time").length, 1)
  assert.ok(f.container.querySelector('a[href="/projects/42?view=overview"] h3').classList.contains("line-through"))
  assert.match(f.container.querySelector('a[href="/projects/43?view=overview"]').textContent, /進行中.*0\/0 完了/s)
  await f.navigate("/projects?view=list")
  assert.equal(f.container.querySelectorAll('a[href*="view=overview"]').length, 3)
  assert.equal(f.state.calls.length, 1, "switching query views must not fetch every Project separately")
})

test("board has only active/completed columns, correct counts, same data and no extra requests", async t => {
  const f = await fixture(t, s => { s.params = new URLSearchParams("view=board") })
  const board = f.container.querySelector('[aria-label="プロジェクトボード"]')
  assert.ok(board)
  assert.deepEqual([...board.querySelectorAll("section > h2")].map(e => e.textContent), ["進行中2", "完了1"])
  assert.equal(board.querySelectorAll('[role="progressbar"]').length, 3)
  assert.doesNotMatch(f.container.textContent, /未着手|バックログ|レビュー中|PRO|ベロシティ|ワークスペース/)
  assert.equal(f.container.querySelector('nav a[aria-current="page"]').textContent, "ボード")
  await f.click('nav a[href="/projects?view=list"]')
  assert.equal(f.container.querySelector('[aria-label="プロジェクトボード"]'), null)
  assert.equal(f.state.calls.length, 1)
})

test("filters use overview completion, keep counts and persist through view switches", async t => {
  const f = await fixture(t)
  await f.click('button[aria-label="完了 1件"]')
  assert.equal(f.container.querySelectorAll('a[href*="view=overview"]').length, 1)
  assert.ok(f.container.querySelector('a[href="/projects/42?view=overview"]'))
  await f.click('nav a[href="/projects?view=board"]')
  assert.deepEqual([...f.container.querySelectorAll("section > h2")].map(e => e.textContent), ["進行中0", "完了1"])
  await f.click('button[aria-label="進行中 2件"]')
  assert.equal(f.container.querySelectorAll('a[href*="view=overview"]').length, 2)
  assert.equal(f.container.querySelector('button[aria-pressed="true"]').getAttribute("aria-label"), "進行中 2件")
  await f.click('button[aria-label="すべて 3件"]')
  assert.equal(f.container.querySelectorAll('a[href*="view=overview"]').length, 3)
})

test("new creation retains view=create, input after failure, prevents double submit, then opens created Project", async t => {
  const f = await fixture(t)
  await f.click('a[href="/projects?view=create"]')
  assert.match(f.container.querySelector("h1").textContent, /プロジェクトを作成/)
  const input = f.container.querySelector("input")
  assert.equal(input.value, "", "an example name must not become saved user input")
  assert.equal(f.container.querySelector("textarea").value, "")
  assert.ok(input.placeholder.length > 0)
  assert.equal(f.container.querySelector('button[type="submit"]').disabled, true)
  await f.click('button[type="submit"]')
  assert.equal(f.state.calls.filter(c => c.init?.method === "POST").length, 0)
  await act(() => { Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value").set.call(input, "新規プロジェクト"); input.dispatchEvent(new win.Event("input", { bubbles: true })) })
  f.state.respond = async () => { throw Error("保存できませんでした") }
  await f.click('button[type="submit"]')
  assert.match(f.container.textContent, /保存できませんでした/)
  assert.equal(input.value, "新規プロジェクト")
  let finish
  const pending = new Promise(resolve => { finish = resolve })
  f.state.respond = async (_path, init) => init?.method === "POST" ? pending : { projects: samples() }
  await f.click('button[type="submit"]')
  assert.equal(f.container.querySelector('button[type="submit"]').disabled, true)
  await f.click('button[type="submit"]')
  assert.equal(f.state.calls.filter(c => c.init?.method === "POST").length, 2, "disabled submit must not send again")
  await act(async () => finish({ project: { id: "99" } }))
  assert.equal(f.state.pushes.at(-1), "/projects/99")
  const writes = f.state.calls.filter(c => c.init?.method === "POST")
  assert.equal(writes.length, 2)
  assert.equal(JSON.parse(writes.at(-1).init.body).project.name, "新規プロジェクト")
  assert.equal(JSON.parse(writes.at(-1).init.body).project.outcome, "")
})

test("empty list preserves create and view/filter controls; an empty board still has two zero-count columns", async t => {
  const f = await fixture(t, s => { s.projects = [] })
  assert.ok(f.container.querySelector('[aria-label="0件"]'))
  assert.match(f.container.textContent, /プロジェクトはまだありません/)
  assert.ok(f.container.querySelector('a[href="/projects?view=create"]'))
  await f.click('nav a[href="/projects?view=board"]')
  assert.deepEqual([...f.container.querySelectorAll("section > h2")].map(e => e.textContent), ["進行中0", "完了0"])
})

test("fetch failure stays distinct from empty, does not render raw error, and retry restores the list", async t => {
  const f = await fixture(t, s => { s.respond = async () => { throw Error("private-response-marker") } })
  assert.match(f.container.textContent, /プロジェクトを読み込めませんでした/)
  assert.doesNotMatch(f.container.textContent, /private-response-marker|プロジェクトはまだありません/)
  f.state.respond = async () => ({ projects: samples() })
  await f.click("button")
  assert.equal(f.container.querySelectorAll('a[href*="view=overview"]').length, 3)
})

test("missing aggregates keep name cards, create/detail links and both views usable without invented status", async t => {
  const f = await fixture(t, s => { s.projects = [{ id: "41", name: "旧レスポンス" }] })
  assert.match(f.container.textContent, /「進行中」「完了」の件数には含めていません/)
  assert.ok(f.container.querySelector('a[href="/projects/41?view=overview"]'))
  assert.equal(f.container.querySelectorAll('[role="progressbar"], time').length, 0)
  assert.equal(f.container.querySelectorAll('.line-through').length, 0)
  assert.doesNotMatch(f.container.textContent, /NaN|プロジェクトを読み込めませんでした/)
  assert.ok(f.container.querySelector('button[aria-label="進行中 0件"]'))
  assert.ok(f.container.querySelector('button[aria-label="完了 0件"]'))
  await f.navigate("/projects?view=board")
  assert.match(f.container.textContent, /「進行中」「完了」の件数には含めていません/)
  assert.ok(f.container.querySelector('a[href="/projects/41?view=overview"]'))
  assert.deepEqual([...f.container.querySelectorAll("section > h2")].map(e => e.textContent), ["進行中0", "完了0"])
  assert.equal(f.container.querySelector('[aria-label="プロジェクトボード"] a[href*="view=overview"]'), null)
  await f.click('a[href="/projects?view=create"]')
  assert.match(f.container.querySelector("h1").textContent, /プロジェクトを作成/)
})

test("one invalid Project does not hide valid Projects; only classified Projects count in status filters and columns", async t => {
  const f = await fixture(t, s => { s.projects.push(sample("44", "不正な集計", 1, 2, "2026-11-23T03:00:00Z")) })
  assert.equal(f.container.querySelectorAll('a[href*="view=overview"]').length, 4)
  const unknown = f.container.querySelector('a[href="/projects/44?view=overview"]')
  assert.equal(unknown.textContent, "不正な集計")
  assert.equal(unknown.querySelector('[role="progressbar"], time'), null)
  assert.ok(f.container.querySelector('button[aria-label="進行中 2件"]'))
  assert.ok(f.container.querySelector('button[aria-label="完了 1件"]'))
  await f.click('button[aria-label="完了 1件"]')
  assert.equal(f.container.querySelector('a[href="/projects/44?view=overview"]'), null)
  assert.equal(f.container.querySelectorAll('a[href*="view=overview"]').length, 1)
  await f.click('button[aria-label="進行中 2件"]')
  assert.equal(f.container.querySelector('a[href="/projects/44?view=overview"]'), null)
  await f.click('button[aria-label="すべて 4件"]')
  await f.navigate("/projects?view=board")
  assert.deepEqual([...f.container.querySelectorAll("section > h2")].map(e => e.textContent), ["進行中2", "完了1"])
  assert.ok(f.container.querySelector('a[href="/projects/44?view=overview"]'))
})

test("valid to legacy to valid responses model a Worker rollback and recovery without losing Project navigation", async t => {
  const f = await fixture(t)
  f.state.projects = [{ id: "41", name: "SNS運用" }]
  // Use the browser's existing refresh path rather than remounting the page.
  await act(async () => window.dispatchEvent(new Event("pageshow")))
  assert.ok(f.container.querySelector('a[href="/projects/41?view=overview"]'))
  assert.equal(f.container.querySelectorAll('[role="progressbar"]').length, 0)
  assert.doesNotMatch(f.container.textContent, /プロジェクトを読み込めませんでした/)
  f.state.projects = samples()
  await act(async () => window.dispatchEvent(new Event("pageshow")))
  assert.equal(f.container.querySelectorAll('[role="progressbar"]').length, 3)
  assert.ok(f.container.querySelector('button[aria-label="完了 1件"]'))
})

test("explicit completed_at controls list filters and board independently of Task progress", async t => {
  const f = await fixture(t, s => { s.projects = [
    { ...sample("41", "Task全完了だが継続", 2, 2), completed_at: null },
    { ...sample("42", "明示的に閉じたProject", 5, 1), completed_at: "2026-11-22T10:00:00Z" },
    { id: "43", name: "集計未配備の完了Project", completed_at: "2026-11-22T10:00:00Z" },
  ] })
  assert.equal(f.container.querySelector('a[href="/projects/41?view=overview"] h3').classList.contains("line-through"), false)
  assert.ok(f.container.querySelector('a[href="/projects/42?view=overview"] h3').classList.contains("line-through"))
  assert.match(f.container.querySelector('a[href="/projects/42?view=overview"]').textContent, /1\/5 完了/)
  assert.ok(f.container.querySelector('a[href="/projects/43?view=overview"] h3').classList.contains("line-through"))
  assert.equal(f.container.querySelector('a[href="/projects/43?view=overview"] [role="progressbar"]'), null)
  await f.navigate("/projects?view=board")
  assert.deepEqual([...f.container.querySelectorAll("section > h2")].map(e => e.textContent), ["進行中1", "完了2"])
  await f.click('button[aria-label="完了 2件"]')
  assert.equal(f.container.querySelectorAll('a[href*="view=overview"]').length, 2)
})

test("a late pre-deletion list cannot overwrite the newer empty list", async t => {
  let resolve
  const gate = new Promise(r => { resolve = r })
  const f = await fixture(t, s => { s.respond = () => gate })
  f.state.respond = async (_path, init) => init?.method === "DELETE" ? undefined : ({ projects: [] })
  await act(async () => deleteProject("41"))
  assert.match(f.container.textContent, /プロジェクトはまだありません/)
  await act(async () => resolve({ projects: samples() }))
  assert.match(f.container.textContent, /プロジェクトはまだありません/)
  assert.equal(f.container.querySelectorAll('a[href*="view=overview"]').length, 0)
})

for (const view of ["list", "board"]) {
  test(`最新${view}画面は削除後も件数・フィルタ・他Projectを維持し、古い応答で復活しない`, async t => {
    const f = await fixture(t, s => {
      s.params = new URLSearchParams(`view=${view}`)
      s.projects = samples().map(p => ({ ...p, completed_at: p.id === "42" ? "2026-11-22T10:00:00Z" : null }))
      s.respond = async (_path, init) => init?.method === "DELETE" ? undefined : { projects: s.projects }
    })
    assert.ok(f.container.querySelector('[aria-label="3件"]'))
    await act(async () => deleteProject("41"))
    assert.equal(f.state.calls.filter(c => c.init?.method === "DELETE").length, 1)
    assert.equal(f.container.querySelector('a[href="/projects/41?view=overview"]'), null)
    assert.ok(f.container.querySelector('[aria-label="2件"]'))
    assert.ok(f.container.querySelector('a[href="/projects/42?view=overview"]'))
    assert.ok(f.container.querySelector('a[href="/projects/43?view=overview"]'))
    await f.click('button[aria-label="完了 1件"]')
    assert.equal(f.container.querySelectorAll('a[href*="view=overview"]').length, 1)
    await f.click('button[aria-label="すべて 2件"]')
    await f.navigate(view === "list" ? "/projects?view=board" : "/projects?view=list")
    assert.equal(f.container.querySelectorAll('a[href*="view=overview"]').length, 2)
    assert.equal(f.container.querySelector('a[href="/projects/41?view=overview"]'), null)
    assert.equal(f.state.projects.length, 3, "古いAPI応答は削除前の3件のまま")
  })
}

test("deleted Project share links are fetched only when the owner opens their controls", async t => {
  const f = await fixture(t, state => {
    state.respond = async path => path === "/api/v1/project-templates"
      ? [{ public_slug: "a".repeat(24), title: "公開中の型", clone_count: 2, is_published: true }]
      : { projects: state.projects }
  })
  assert.deepEqual(f.state.calls.map(call => call.path), ["/api/v1/projects"])
  const panel = [...f.container.querySelectorAll("details")].find(el => el.textContent.includes("削除したProject"))
  assert.ok(panel)
  await act(async () => {
    panel.open = true
    await new Promise(resolve => setTimeout(resolve, 10))
  })
  assert.deepEqual(f.state.calls.map(call => call.path), ["/api/v1/projects", "/api/v1/project-templates"])
  assert.match(panel.textContent, /公開中の型/)
  assert.match(panel.textContent, /公開を停止/)
})
