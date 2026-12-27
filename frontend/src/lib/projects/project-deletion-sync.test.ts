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
const dir = mkdtempSync(join(tmpdir(), "project-deletion-sync-")), outfile = join(dir, "fixture.cjs")
await build({ absWorkingDir: frontend, outfile, platform: "node", format: "cjs", bundle: true, logLevel: "silent",
  stdin: { resolveDir: frontend, loader: "tsx", contents: "export{fetchProjects,createProject,deleteProject}from'./src/lib/api/projects';export{fetchTasks,TASKS_CHANGED_EVENT}from'./src/lib/api/tasks';export{PROJECTS_CHANGED_EVENT}from'./src/lib/projects/events';export{ApiException}from'@/lib/api/client';export{clearDeletedProjects,rememberDeletedProject}from'./src/lib/projects/deleted-projects';export{createdProjectIds,rememberCreatedProject,clearCreatedProjects}from'./src/lib/projects/created-projects'" },
  plugins: [{ name: "api", setup(b) {
    b.onResolve({ filter: /^@\/lib\/api\/client$/ }, () => ({ path: "client", namespace: "mock" }))
    b.onLoad({ filter: /.*/, namespace: "mock" }, () => ({ contents: `export class ApiException extends Error{constructor(status,error){super(error.message);this.status=status;this.error=error}};export const apiFetch=(...a)=>globalThis.__projectDeletion.api(...a);export const apiFetchForOwner=async(path,owner,init)=>{if(owner!==globalThis.__projectDeletion.owner)throw new ApiException(0,{code:'session_mismatch',message:'account changed'});return apiFetch(path,init)};export const readFreshBrowserSessionUserId=async()=>globalThis.__projectDeletion.owner;export const readPersistedBrowserSessionUserId=readFreshBrowserSessionUserId;export const userFacingApiError=e=>e.message;export const isSessionMismatchError=e=>e?.error?.code==='session_mismatch';`, loader: "js", resolveDir: frontend }))
  } }],
})
const win = new Window({ url: "https://app.example/projects" })
for (const key of ["window", "document", "sessionStorage", "localStorage", "Event", "CustomEvent"])
  Object.defineProperty(globalThis, key, { configurable: true, value: key === "window" ? win : win[key] })
after(() => { stop(); win.happyDOM.close(); rmSync(dir, { recursive: true, force: true }) })
const load = () => { delete req.cache[req.resolve(outfile)]; return req(outfile) }
const project = { id: "12", name: "削除するProject" }
function fixture() {
  win.history.replaceState({}, "", "/projects")
  win.sessionStorage.clear()
  const state = { owner: "owner-a", deleteFailure: null, projectReads: 0, taskReads: 0, deletes: 0,
    createdProject: { id: "99", name: "private-created-name" }, detailReads: 0, createGate: null, createFailure: null, detailFailure: null,
    loginPaths: [], deleted: false, deleteGate: null, projectGate: null, detailGate: null, listFailure: null,
    api: async (path, init = {}) => {
      if (init.method === "POST" && path === "/api/v1/projects") { if (state.createGate) await state.createGate.promise; if (state.createFailure) throw state.createFailure; return { project: state.createdProject } }
      if (init.method === "DELETE") { state.deletes++; if (state.deleteGate) await state.deleteGate.promise; if (state.deleteFailure) throw state.deleteFailure; state.deleted = true; return undefined }
      if (path === "/api/v1/projects/99") { state.detailReads++; if (state.detailGate) await state.detailGate.promise; if (state.detailFailure) throw state.detailFailure; return { project: state.createdProject } }
      if (path.startsWith("/api/v1/projects")) { state.projectReads++; if (state.listFailure) throw state.listFailure; if (state.projectGate) return state.projectGate.promise; return { projects: [project] } }
      if (path === "/api/v1/tasks") { state.taskReads++; return { tasks: [{ id: "3", project_id: state.deleted ? null : "12" }] } }
      throw Error("unexpected path")
    },
  }
  win.location.assign = path => { state.loginPaths.push(path) }
  globalThis.__projectDeletion = state
  return { state, api: load() }
}
function deferred() { let resolve; const promise = new Promise(r => { resolve = r }); return { promise, resolve } }

test("confirmed creation survives navigation/module reload with ID-only storage and a live detail check", async () => {
  const { api, state } = fixture()
  await api.createProject({ name: "private-created-name" })
  assert.equal(JSON.stringify([...Array(win.sessionStorage.length)].map((_, i) => win.sessionStorage.getItem(win.sessionStorage.key(i)))).includes("private-created-name"), false)
  assert.deepEqual((await api.fetchProjects()).map(p => p.id), ["99", "12"])
  assert.deepEqual((await load().fetchProjects()).map(p => p.id), ["99", "12"])
  assert.equal(state.detailReads, 2)
  assert.deepEqual(await api.fetchProjects({ q: "削除" }), [project], "a creation receipt must not bypass search or limit")
})

test("created references expire, are bounded and clear without depending on browser storage", async () => {
  const { api } = fixture(), now = Date.now()
  for (let i = 1; i <= 30; i++) api.rememberCreatedProject("owner-a", String(i), now)
  assert.equal(api.createdProjectIds("owner-a", now).length, 20)
  assert.equal(api.createdProjectIds("owner-a", now + 5 * 60_000).length, 0)
  api.clearCreatedProjects(win.sessionStorage)
  assert.equal(win.sessionStorage.length, 0)
  const get = win.sessionStorage.getItem, set = win.sessionStorage.setItem
  win.sessionStorage.getItem = win.sessionStorage.setItem = () => { throw Error("storage blocked") }
  try {
    api.rememberCreatedProject("owner-a", "99", now)
    assert.deepEqual(api.createdProjectIds("owner-a", now), ["99"])
    api.clearCreatedProjects()
    assert.deepEqual(api.createdProjectIds("owner-a", now), [])
  } finally { win.sessionStorage.getItem = get; win.sessionStorage.setItem = set }
})

test("authoritative lists are not duplicated, and forbidden details are forgotten", async () => {
  const { api, state } = fixture()
  await api.createProject({ name: "new" })
  state.projectGate = { promise: Promise.resolve({ projects: [state.createdProject, project] }) }
  assert.deepEqual((await api.fetchProjects()).map(p => p.id), ["99", "12"])
  assert.equal(state.detailReads, 0)
  state.projectGate = null
  state.detailFailure = new api.ApiException(403, { code: "forbidden", message: "denied" })
  assert.deepEqual(await api.fetchProjects(), [project])
  state.detailFailure = null
  assert.deepEqual(await api.fetchProjects(), [project])
  assert.equal(state.detailReads, 1)
})

for (const [status, code] of [[503, "unavailable"], [502, "bad_gateway"], [0, "network_error"]]) {
  test(`supplemental ${code} preserves the successful list and retries the created ID on the next read`, async () => {
    const { api, state } = fixture()
    await api.createProject({ name: "new" })
    state.detailFailure = new api.ApiException(status, { code, message: "temporary failure" })
    assert.deepEqual(await api.fetchProjects(), [project])
    assert.deepEqual(api.createdProjectIds("owner-a"), ["99"])
    state.detailFailure = null
    assert.deepEqual((await api.fetchProjects()).map(p => p.id), ["99", "12"])
    assert.equal(state.detailReads, 2)
  })
}

test("supplementation does not hide authentication, session or response-integrity failures", async () => {
  const { api, state } = fixture()
  await api.createProject({ name: "new" })
  for (const [status, code] of [[401, "authentication_required"], [0, "session_mismatch"]]) {
    state.detailFailure = new api.ApiException(status, { code, message: "authentication changed" })
    await assert.rejects(api.fetchProjects(), e => e.status === status && e.error.code === code)
    assert.deepEqual(api.createdProjectIds("owner-a"), ["99"])
  }
  state.detailFailure = null
  state.createdProject = { id: "100", name: "unexpected response" }
  await assert.rejects(api.fetchProjects(), /Project mismatch/)
})

test("a failed primary list still rejects without attempting supplementation", async () => {
  const { api, state } = fixture()
  await api.createProject({ name: "new" })
  state.listFailure = new api.ApiException(503, { code: "unavailable", message: "list failed" })
  await assert.rejects(api.fetchProjects(), e => e === state.listFailure)
  assert.equal(state.detailReads, 0)
})

test("transient detail failure cannot return the previous owner's list after account replacement or logout", async () => {
  for (const nextOwner of ["owner-b", null]) {
    const { api, state } = fixture(), gate = deferred()
    await api.createProject({ name: "new" })
    state.detailGate = gate
    state.detailFailure = new api.ApiException(503, { code: "unavailable", message: "detail failed" })
    const pending = api.fetchProjects()
    await new Promise(r => setTimeout(r, 0))
    assert.equal(state.detailReads, 1)
    state.owner = nextOwner
    gate.resolve()
    await assert.rejects(pending, e => e.error.code === (nextOwner ? "session_mismatch" : "authentication_required"))
  }
})

test("malformed, duplicate or far-future stored creation references cannot issue unbounded lookups", () => {
  const { api } = fixture(), now = Date.now()
  win.sessionStorage.setItem("renote.project-creations.owner-a", JSON.stringify([
    ["99", now + 60_000], ["99", now + 60_000], ["bad/id", now + 60_000],
    ["10", "not a timestamp"], ["11", now + 6 * 60_000],
  ]))
  assert.deepEqual(api.createdProjectIds("owner-a", now), ["99"])
  win.sessionStorage.setItem("renote.project-creations.owner-a", "{broken")
  assert.deepEqual(load().createdProjectIds("owner-a", now), [])
})

test("created IDs cannot leak across owners, and forbidden/missing details are forgotten", async () => {
  const { api, state } = fixture()
  await api.createProject({ name: "private-created-name" })
  state.owner = "owner-b"
  assert.deepEqual(await api.fetchProjects(), [project]); assert.equal(state.detailReads, 0)
  state.owner = "owner-a"
  state.detailFailure = new api.ApiException(404, { code: "not_found", message: "missing" })
  assert.deepEqual(await api.fetchProjects(), [project]); assert.equal(state.detailReads, 1)
  state.detailFailure = null
  assert.deepEqual(await api.fetchProjects(), [project]); assert.equal(state.detailReads, 1)
})

test("an old list resolving after create is supplemented and a confirmed deletion is never resurrected", async () => {
  const { api, state } = fixture(), gate = deferred(); state.projectGate = gate
  const old = api.fetchProjects(); await new Promise(r => setTimeout(r, 0))
  await api.createProject({ name: "new" })
  gate.resolve({ projects: [project] })
  assert.deepEqual((await old).map(p => p.id), ["99", "12"])
  state.projectGate = null
  await api.deleteProject("99")
  assert.deepEqual(await api.fetchProjects(), [project])
})

test("failed or anonymous creation records no ID and a switched account never receives the old create response", async () => {
  const { api, state } = fixture()
  state.createFailure = Error("creation failed")
  await assert.rejects(api.createProject({ name: "new" }))
  assert.deepEqual(await api.fetchProjects(), [project]); assert.equal(state.detailReads, 0)
  state.createFailure = null
  const gate = deferred(); state.createGate = gate
  const pending = api.createProject({ name: "new" }); await new Promise(r => setTimeout(r, 0))
  state.owner = "owner-b"; gate.resolve()
  await assert.rejects(pending, e => e.error.code === "session_mismatch")
  assert.deepEqual(await api.fetchProjects(), [project]); assert.equal(state.detailReads, 0)
  state.owner = null
  await assert.rejects(api.createProject({ name: "new" }), e => e.error.code === "authentication_required")
})

test("successful DELETE is called once, notifies lists and removes the stale Project after module reload", async () => {
  const { api, state } = fixture()
  let projectEvents = 0, taskEvents = 0
  const p = () => { projectEvents++ }, t = () => { taskEvents++ }
  win.addEventListener(api.PROJECTS_CHANGED_EVENT, p); win.addEventListener(api.TASKS_CHANGED_EVENT, t)
  try {
    assert.equal((await api.fetchProjects()).length, 1)
    await api.deleteProject("12")
    assert.equal(state.deletes, 1)
    assert.equal(projectEvents, 1)
    assert.equal(taskEvents, 1)
    assert.deepEqual(await api.fetchProjects(), [])
    assert.deepEqual(await load().fetchProjects(), [], "full navigation must not resurrect a confirmed deletion")
    assert.deepEqual(await api.fetchProjects({ q: "削除" }), [])
  } finally { win.removeEventListener(api.PROJECTS_CHANGED_EVENT, p); win.removeEventListener(api.TASKS_CHANGED_EVENT, t) }
})

test("a pre-delete list that arrives late cannot restore the deleted Project", async () => {
  const { api, state } = fixture(); const gate = deferred(); state.projectGate = gate
  const before = api.fetchProjects(); await new Promise(r => setTimeout(r, 0))
  await api.deleteProject("12")
  state.projectGate = null
  assert.deepEqual(await api.fetchProjects(), [])
  gate.resolve({ projects: [project] })
  assert.deepEqual(await before, [])
})

test("failed deletion retains the Project and does not invalidate Task cache", async () => {
  const { api, state } = fixture()
  await api.fetchTasks()
  state.deleteFailure = new api.ApiException(503, { code: "unavailable", message: "failed" })
  await assert.rejects(api.deleteProject("12"))
  assert.deepEqual(await api.fetchProjects(), [project])
  await api.fetchTasks(); assert.equal(state.taskReads, 1)
})

test("Project deletion invalidates cached Task associations", async () => {
  const { api, state } = fixture()
  assert.equal((await api.fetchTasks())[0].project_id, "12")
  await api.deleteProject("12")
  assert.equal((await api.fetchTasks())[0].project_id, null)
  assert.equal(state.taskReads, 2)
})

test("deleted IDs are scoped to the owner and storage failure cannot fail a committed deletion", async () => {
  const { api, state } = fixture()
  await api.deleteProject("12")
  state.owner = "owner-b"
  assert.deepEqual(await api.fetchProjects(), [project])
  state.owner = "owner-a"
  const set = win.sessionStorage.setItem
  win.sessionStorage.setItem = () => { throw Error("storage unavailable") }
  try { await api.deleteProject("12"); assert.deepEqual(await api.fetchProjects(), []) }
  finally { win.sessionStorage.setItem = set }
})


test("an old request finalizer cannot evict the new shared request", async () => {
  const { api, state } = fixture(), first = deferred(), second = deferred()
  state.projectGate = first
  const old = api.fetchProjects(); await new Promise(r => setTimeout(r, 0))
  await api.deleteProject("12")
  state.projectGate = second
  const current = api.fetchProjects(); await new Promise(r => setTimeout(r, 0))
  first.resolve({ projects: [project] }); await old
  const joined = api.fetchProjects(); await new Promise(r => setTimeout(r, 0))
  assert.equal(state.projectReads, 2)
  second.resolve({ projects: [project] })
  assert.deepEqual(await current, []); assert.deepEqual(await joined, [])
})

test("account replacement rejects old results and does not hide another owner's Project", async () => {
  const { api, state } = fixture(), gate = deferred()
  state.projectGate = gate
  const old = api.fetchProjects(); await new Promise(r => setTimeout(r, 0))
  state.owner = "owner-b"
  gate.resolve({ projects: [project] })
  await assert.rejects(old, e => e.error.code === "session_mismatch")
  state.projectGate = null
  assert.deepEqual(await api.fetchProjects(), [project])
})

test("a committed deletion that completes during account replacement is recorded only for its owner", async () => {
  const { api, state } = fixture(), gate = deferred(); state.deleteGate = gate
  const deletion = api.deleteProject("12"); await new Promise(r => setTimeout(r, 0))
  state.owner = "owner-b"; gate.resolve()
  await assert.doesNotReject(deletion)
  assert.equal(state.deletes, 1)
  assert.deepEqual(state.loginPaths, [])
  assert.deepEqual(await api.fetchProjects(), [project])
  state.owner = "owner-a"
  assert.deepEqual(await load().fetchProjects(), [])
})

test("storage is bounded, ignores malformed records, and clears on sign-out", async () => {
  const { api } = fixture()
  win.sessionStorage.setItem("renote.project-deletions.owner-a", "{broken")
  assert.deepEqual(await api.fetchProjects(), [project])
  for (let i = 1; i <= 150; i++) api.rememberDeletedProject("owner-a", String(i))
  const ids = JSON.parse(win.sessionStorage.getItem("renote.project-deletions.owner-a"))
  assert.equal(ids.length, 100)
  assert.equal(ids.includes("150"), true)
  api.clearDeletedProjects(win.sessionStorage)
  assert.equal(win.sessionStorage.length, 0)
  assert.deepEqual(await api.fetchProjects(), [project])
})


test("a missing live owner cannot read or delete using an older cached session", async () => {
  const { api, state } = fixture(); state.owner = null
  await assert.rejects(api.fetchProjects(), e => e.status === 401 && e.error.code === "authentication_required" && /ログインし直して/.test(e.message))
  await assert.rejects(api.deleteProject("12"), e => e.status === 401 && e.error.code === "authentication_required")
  assert.ok(state.loginPaths.every(path => path === "/login?next=%2Fprojects"))
  assert.equal(state.loginPaths.length, 2)
  assert.equal(state.projectReads, 0); assert.equal(state.deletes, 0)
})

test("storage unavailable on the first deletion keeps in-memory suppression without failing DELETE", async () => {
  const { api, state } = fixture(), get = win.sessionStorage.getItem, set = win.sessionStorage.setItem
  win.sessionStorage.getItem = () => { throw Error("storage blocked") }
  win.sessionStorage.setItem = () => { throw Error("storage blocked") }
  try {
    await api.deleteProject("12")
    assert.equal(state.deletes, 1)
    assert.deepEqual(await api.fetchProjects(), [])
    api.clearDeletedProjects()
  } finally { win.sessionStorage.getItem = get; win.sessionStorage.setItem = set }
})


test("m1: ログイン後の戻り先を保持し、公開readerは勝手にログインへ移動しない", async () => {
  const { api, state } = fixture(); state.owner = null
  win.history.replaceState({}, "", "/projects?view=board")
  await assert.rejects(api.fetchProjects(), e => e.error.code === "authentication_required")
  assert.deepEqual(state.loginPaths, ["/login?next=%2Fprojects%3Fview%3Dboard"])
  state.loginPaths = []
  win.history.replaceState({}, "", "/p/public")
  await assert.rejects(api.fetchProjects(), e => e.error.code === "authentication_required")
  assert.deepEqual(state.loginPaths, [])
  assert.equal(state.projectReads, 0)
})

test("m1: 取得中のlogoutは結果を捨ててログインへ案内する", async () => {
  const { api, state } = fixture(), gate = deferred(); state.projectGate = gate
  const pending = api.fetchProjects(); await new Promise(r => setTimeout(r, 0))
  state.owner = null; gate.resolve({ projects: [project] })
  await assert.rejects(pending, e => e.status === 401 && e.error.code === "authentication_required")
  assert.deepEqual(state.loginPaths, ["/login?next=%2Fprojects"])
})

test("m2: 削除確定後のlogoutも成功を覆さず、送信時ownerの削除情報だけを保持する", async () => {
  const { api, state } = fixture(), gate = deferred(); state.deleteGate = gate
  const pending = api.deleteProject("12"); await new Promise(r => setTimeout(r, 0))
  state.owner = null; gate.resolve()
  await assert.doesNotReject(pending)
  assert.equal(state.deletes, 1)
  assert.deepEqual(state.loginPaths, [])
  state.owner = "owner-b"; assert.deepEqual(await api.fetchProjects(), [project])
  state.owner = "owner-a"; assert.deepEqual(await load().fetchProjects(), [])
})
