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
const directory = mkdtempSync(join(tmpdir(), "renote-project-reader-"))
const outfile = join(directory, "fixture.cjs")
const mocks = {
  "next/link": "import React from 'react';export default function Link({children,...props}){return React.createElement('a',props,children)}",
  "next/navigation": "export const useSearchParams=()=>globalThis.__projectReader.params;export const useRouter=()=>({push(){},replace(){},refresh(){}})",
  "@/lib/api/client": "export class ApiException extends Error{constructor(status,error){super(error.message);this.status=status;this.error=error}};export const apiFetch=(...a)=>globalThis.__projectReader.api(a[0],undefined,a[1]);export const apiFetchForOwner=(...a)=>globalThis.__projectReader.api(...a);export const readFreshBrowserSessionUserId=()=>globalThis.__projectReader.readOwner();export const readPersistedBrowserSessionUserId=readFreshBrowserSessionUserId",
  "@/lib/supabase/client": "export const createSupabaseBrowserClient=()=>({auth:{onAuthStateChange(cb){globalThis.__projectReader.listeners.add(cb);return{data:{subscription:{unsubscribe(){globalThis.__projectReader.listeners.delete(cb)}}}}}}})",
  "@/components/projects/ProjectShell": "import React from 'react';export const ProjectShell=({children,projectName})=>React.createElement('main',null,React.createElement('h1',null,projectName),children)",
  "@/lib/pwa/outbox-sync": "export const createWithOfflineQueue=()=>{throw Error('not used')}",
  "@/lib/product-events": "export const trackProjectRevisited=()=>{}",
  "@/hooks/useDocumentWikiLinks": "export const useDocumentWikiLinks=()=>undefined",
}
await build({
  absWorkingDir: frontend, outfile, platform: "node", format: "cjs", bundle: true, logLevel: "silent",
  stdin: { contents: "export{act,createElement}from'react';export{createRoot}from'react-dom/client';export{ProjectDocumentsClient}from'./src/components/projects/ProjectDocumentsClient';export{ApiException}from'@/lib/api/client'", resolveDir: frontend, loader: "tsx" },
  plugins: [{ name: "reader-boundaries", setup(b) {
    b.onResolve({ filter: /^(?:react|react-dom)(?:\/.*)?$/ }, a => ({ path: req.resolve(a.path), external: true }))
    b.onResolve({ filter: /.*/ }, a => Object.hasOwn(mocks, a.path) ? { path: a.path, namespace: "mock" } : undefined)
    b.onLoad({ filter: /.*/, namespace: "mock" }, a => ({ contents: mocks[a.path], loader: "js", resolveDir: frontend }))
  } }],
})
const win = new Window({ url: "https://app.example/projects/41?view=documents" })
for (const name of ["document", "navigator", "HTMLElement", "Element", "Node", "Event", "MouseEvent"])
  Object.defineProperty(globalThis, name, { configurable: true, value: win[name] })
Object.defineProperty(globalThis, "window", { configurable: true, value: win })
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const { act, createElement, createRoot, ProjectDocumentsClient, ApiException } = createRequire(import.meta.url)(outfile)
after(() => { stop(); win.happyDOM.close(); rmSync(directory, { recursive: true, force: true }) })
function deferred() { let resolve; const promise = new Promise(r => { resolve = r }); return { promise, resolve } }
const body = "# はじめに\n\n- 手順1\n- 手順2\n\n| 項目 | 内容 |\n| --- | --- |\n| 確認 | 表の内容 |\n\n```js\nconst result = true\n```\n\n" + "長い手順の説明\n\n".repeat(1000) + "## 最後の手順\n本文末尾まで読める"
function doc(id = "36", projectId = "41") { return { id, title: `資料${id}`, body, document_kind: "knowledge", project: { id: projectId }, external_source: null } }
async function fixture(t, setup = () => {}) {
  const state = { owner: "owner-a", params: new URLSearchParams("view=documents"), listeners: new Set(), calls: [],
    readOwner: async () => state.owner,
    api: async (path, owner, options) => {
      state.calls.push({ path, owner, options })
      return state.respond(path, owner)
    },
    respond: async path => {
      if (/\/api\/v1\/projects\/[^/]+\/tasks/.test(path)) return { project: { id: path.split("/")[4] }, tasks: [], next_cursor: null }
      if (path.startsWith("/api/v1/projects/")) return { project: { id: path.split("/").at(-1), name: "試験Project", outcome: "" } }
      if (path.startsWith("/api/v1/documents?")) return { documents: [doc()], next_cursor: null }
      return { document: doc(path.split("/").at(-1)) }
    },
  }
  setup(state)
  globalThis.__projectReader = state
  const container = document.createElement("div"); document.body.append(container)
  const root = createRoot(container)
  let projectId = "41"
  const render = () => root.render(createElement(ProjectDocumentsClient, { projectId }))
  await act(async () => render())
  t.after(async () => { await act(() => root.unmount()); container.remove() })
  const navigate = async (id, project = projectId) => { projectId = project; state.params = new URLSearchParams(`view=documents${id === null ? "" : `&document=${id}`}`); await act(async () => render()) }
  const click = async label => { const button = [...container.querySelectorAll("button")].find(b => b.textContent === label); assert.ok(button, label); await act(async () => button.click()) }
  const owner = async id => { state.owner = id; await act(async () => { for (const cb of state.listeners) cb("SIGNED_IN", id ? { user: { id } } : null) }) }
  return { state, container, navigate, click, owner }
}

test("reads full Markdown inside Project using owner-bound GETs, without export", async t => {
  const f = await fixture(t)
  assert.match(f.container.textContent, /資料36/)
  await f.navigate("36")
  assert.ok(f.container.querySelector('section[aria-label="ドキュメント本文"] article'))
  assert.match(f.container.querySelector("article").textContent, /本文末尾まで読める/)
  for (const selector of ["article h1", "article li", "article table", "article pre code"]) assert.ok(f.container.querySelector(selector), selector)
  assert.ok(f.container.querySelector('a[href="/projects/41?view=documents"]'))
  assert.ok(f.state.calls.every(call => call.owner === "owner-a" && call.options.cache === "no-store"))
  assert.ok(f.state.calls.every(call => !call.path.includes("/markdown")))
})

test("paginates, preserves earlier items, retries a failed next page", async t => {
  let fail = true
  const f = await fixture(t, s => { const original = s.respond; s.respond = async path => {
    if (!path.startsWith("/api/v1/documents?")) return original(path)
    const q = new URL(path, "https://app.example").searchParams
    assert.equal(q.get("project_id"), "41"); assert.equal(q.get("limit"), "50")
    if (!q.get("cursor")) return { documents: [doc()], next_cursor: "next" }
    if (fail) throw Error("private failure")
    return { documents: [doc(), doc("37")], next_cursor: null }
  } })
  assert.match(f.container.textContent, /一覧を取得できません/)
  assert.doesNotMatch(f.container.textContent, /private failure|表示できるドキュメントがありません/)
  fail = false; await f.click("もう一度試す")
  assert.equal(f.container.querySelectorAll("li").length, 2)
})

test("empty list and inaccessible Project are distinct; no Document fetch before Project succeeds", async t => {
  const f = await fixture(t, s => { s.respond = async path => {
    if (path.startsWith("/api/v1/projects/")) throw Error("private failure")
    return { documents: [] }
  } })
  assert.match(f.container.textContent, /プロジェクトを開けません/)
  assert.equal(f.state.calls.length, 1)
  f.state.respond = async path => path.startsWith("/api/v1/projects/") ? { project: { id: "41" } } : { documents: [] }
  await f.click("もう一度試す")
  assert.match(f.container.textContent, /表示できるドキュメントがありません/)
})

test("clears old body immediately and ignores a slow response after switching Documents", async t => {
  const late = deferred()
  const f = await fixture(t, s => { const original = s.respond; s.respond = path => path === "/api/v1/documents/37" ? late.promise : original(path) })
  await f.navigate("36"); await f.navigate("37")
  assert.equal(f.container.querySelector("article"), null)
  await f.navigate("38")
  await act(async () => late.resolve({ document: doc("37") }))
  assert.match(f.container.querySelector("article").textContent, /資料38/)
  assert.doesNotMatch(f.container.querySelector("article").textContent, /資料37/)
})

test("rejects wrong Project/Document and invalid identifiers without rendering a body", async t => {
  const f = await fixture(t, s => { const original = s.respond; s.respond = path => path === "/api/v1/documents/36" ? { document: doc("36", "99") } : original(path) })
  await f.navigate("36"); assert.equal(f.container.querySelector("article"), null)
  assert.match(f.container.textContent, /ドキュメントを読み込めません/)
  await f.navigate("0")
  assert.match(f.container.textContent, /一覧から選び直して/)
  assert.equal(f.state.calls.filter(c => c.path === "/api/v1/documents/0").length, 0)
  f.state.respond = async () => ({ document: doc("99") })
  await f.navigate("37"); assert.equal(f.container.querySelector("article"), null)
})

test("retries detail and can open a Document outside the loaded list page", async t => {
  const f = await fixture(t, s => { const original = s.respond; s.respond = path => path === "/api/v1/documents/99" ? Promise.reject(Error("private failure")) : original(path) })
  await f.navigate("99"); assert.match(f.container.textContent, /ドキュメントを読み込めません/)
  f.state.respond = async () => ({ document: doc("99") })
  await f.click("もう一度試す")
  assert.match(f.container.querySelector("article").textContent, /資料99/)
})

test("account and Project changes discard private body and late responses; signout stops reads", async t => {
  const late = deferred()
  const f = await fixture(t, s => { const original = s.respond; s.respond = path => path === "/api/v1/documents/37" ? late.promise : original(path) })
  await f.navigate("36"); await f.navigate("37"); await f.owner("owner-b")
  await act(async () => late.resolve({ document: doc("37") }))
  assert.equal(f.state.calls.at(-1).owner, "owner-b")
  await f.navigate("36", "42")
  assert.equal(f.container.querySelector("article"), null)
  await f.owner(null)
  const count = f.state.calls.length
  await f.navigate("38")
  assert.equal(f.state.calls.length, count)
  assert.equal(f.container.querySelector("article"), null)
})

test("a newer auth event wins over a delayed initial session read", async t => {
  const late = deferred()
  const f = await fixture(t, s => { s.readOwner = () => late.promise })
  assert.equal(f.state.calls.length, 0)
  await f.owner("owner-b")
  await act(async () => late.resolve("owner-a"))
  assert.ok(f.state.calls.length > 0)
  assert.ok(f.state.calls.every(c => c.owner === "owner-b"))
})

test("a late response from the old account cannot replace the new account's body", async t => {
  const late = deferred()
  const f = await fixture(t, s => { const original = s.respond; s.respond = (path, owner) => {
    if (path === "/api/v1/documents/36") return owner === "owner-a" ? late.promise : { document: { ...doc(), body: "新アカウントの本文" } }
    return original(path)
  } })
  await f.navigate("36"); await f.owner("owner-b")
  assert.match(f.container.querySelector("article").textContent, /新アカウントの本文/)
  await act(async () => late.resolve({ document: { ...doc(), body: "古いアカウントの本文" } }))
  assert.doesNotMatch(f.container.textContent, /古いアカウントの本文/)
})

test("a late Project response cannot mount the old Project's Documents", async t => {
  const late = deferred()
  const f = await fixture(t, s => { const original = s.respond; s.respond = path => path === "/api/v1/projects/41" ? late.promise : original(path) })
  await f.navigate(null, "42")
  await act(async () => late.resolve({ project: { id: "41", name: "古いProject" } }))
  assert.doesNotMatch(f.container.textContent, /古いProject/)
  assert.equal(f.state.calls.some(c => c.path.includes("project_id=41")), false)
})

for (const status of [403, 404]) {
  test(`list HTTP ${status} explains owner-only access without a retry loop`, async t => {
    const f = await fixture(t, s => { const original = s.respond; s.respond = async path => {
      if (path.startsWith("/api/v1/documents?")) throw new ApiException(status, { code: "not_found", message: "private failure" })
      const result = await original(path)
      return { project: { ...result.project, role: "editor" } }
    } })
    assert.match(f.container.textContent, /ドキュメント一覧はプロジェクトのオーナーのみ表示できます/)
    assert.doesNotMatch(f.container.textContent, /private failure|表示できるドキュメントがありません/)
    assert.equal([...f.container.querySelectorAll("button")].some(b => b.textContent === "もう一度試す"), false)
    assert.ok(f.container.querySelector('a[href="/projects?view=list"]'))
    assert.equal(f.state.calls.filter(c => c.path.startsWith("/api/v1/documents?")).length, 1)
  })
}

test("access denied while loading more removes the previous list and paging controls", async t => {
  const f = await fixture(t, s => { const original = s.respond; s.respond = async path => {
    if (!path.startsWith("/api/v1/documents?")) return original(path)
    if (path.includes("cursor=")) throw new ApiException(403, { code: "forbidden", message: "private failure" })
    return { documents: [doc()], next_cursor: "next" }
  } })
  assert.match(f.container.textContent, /ドキュメント一覧はプロジェクトのオーナーのみ表示できます/)
  assert.equal(f.container.querySelectorAll("li").length, 0)
  assert.equal(f.container.querySelectorAll("button").length, 0)
})
