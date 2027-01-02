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
const directory = mkdtempSync(join(tmpdir(), "renote-project-timeline-"))
const outfile = join(directory, "fixture.cjs")
const mocks = {
  "@heroui/react/drawer": `
    const group = ({ children }) => children
    export const Drawer = Object.assign(group, {
      Trigger: group, Backdrop: group, Content: group, Dialog: group, Header: group,
      Heading: group, Body: group, Handle: () => null, CloseTrigger: () => null,
    })
  `,
  "@/lib/supabase/client": "export const createSupabaseBrowserClient=()=>({auth:{onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})}})",
  "next/link": "import React from 'react';export default function Link({children,href,prefetch,...props}){return React.createElement('a',{...props,href,onClick:e=>{e.preventDefault();globalThis.__listFixture.navigate(href)}},children)}",
  "next/navigation": "export const usePathname=()=>'/projects';export const useSearchParams=()=>globalThis.__listFixture.params;export const useRouter=()=>({push:href=>globalThis.__listFixture.pushes.push(href)})",
  "@/lib/api/client": "export const apiFetch=(...args)=>globalThis.__listFixture.request(...args);export const apiFetchForOwner=(path,owner,init)=>globalThis.__listFixture.request(path,init,owner);export const readFreshBrowserSessionUserId=async()=>globalThis.__listFixture.readOwner();export class ApiException extends Error{constructor(status,error){super(error.message);this.status=status;this.error=error}};export const readPersistedBrowserSessionUserId=readFreshBrowserSessionUserId;export const isSessionMismatchError=()=>false;",
}
await build({
  absWorkingDir: frontend, outfile, platform: "node", format: "cjs", bundle: true, logLevel: "silent",
  stdin: { contents: "export{ApiException}from'@/lib/api/client';export{OUTBOX_FLUSHED_EVENT,flushUserOutbox,abortOutboxFlush}from'./src/lib/pwa/outbox-sync';export{queuePatch}from'./src/lib/pwa/offline-views';export{OutboxStatusBar}from'./src/components/common/OutboxStatusBar';export{flushOutbox}from'./src/lib/pwa/outbox-flush';export{listOutbox,removeOutbox,updateFailedOutbox,markOutboxFailed}from'./src/lib/pwa/outbox';export{act,createElement}from'react';export{createRoot}from'react-dom/client';export{ProjectHomeClient}from'./src/components/projects/ProjectHomeClient';export{deleteProject}from'./src/lib/api/projects';export{clearDeletedProjects}from'./src/lib/projects/deleted-projects';export{clearCreatedProjects}from'./src/lib/projects/created-projects'", resolveDir: frontend, loader: "tsx" },
  plugins: [{ name: "project-list-boundaries", setup(b) {
    b.onResolve({ filter: /^(?:react|react-dom)(?:\/.*)?$/ }, a => ({ path: req.resolve(a.path), external: true }))
    b.onResolve({ filter: /.*/ }, a => Object.hasOwn(mocks, a.path) ? { path: a.path, namespace: "mock" } : undefined)
    b.onLoad({ filter: /.*/, namespace: "mock" }, a => ({ contents: mocks[a.path], loader: "js", resolveDir: frontend }))
  } }],
})
const win = new Window({ url: "https://app.example/projects" })
for (const name of ["document", "navigator", "HTMLElement", "Element", "Node", "Event", "CustomEvent", "MouseEvent"])
  Object.defineProperty(globalThis, name, { configurable: true, value: win[name] })
Object.defineProperty(globalThis, "window", { configurable: true, value: win })
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const { ApiException, OutboxStatusBar, OUTBOX_FLUSHED_EVENT, flushUserOutbox, queuePatch, listOutbox, removeOutbox, updateFailedOutbox, markOutboxFailed, act, createElement, createRoot, ProjectHomeClient, clearDeletedProjects, clearCreatedProjects } = createRequire(import.meta.url)(outfile)
after(() => { stop(); win.happyDOM.close(); rmSync(directory, { recursive: true, force: true }) })
// Desktop pins only render for dates in the visible window. Keep the fixture week stable.
test.beforeEach(t => t.mock.timers.enable({ apis: ["Date"], now: new Date(2026, 11, 29, 12) }))

const sample = (id, name, total, completed, date = null) => ({ id, name, total_task_count: total, completed_task_count: completed, nearest_scheduled_at: date })
const samples = () => [sample("41", "SNS運用", 6, 2, "2026-11-23T03:00:00Z"), sample("42", "公開を終える", 2, 2), sample("43", "TaskのないProject", 0, 0)]
async function fixture(t, setup = () => {}) {
  clearDeletedProjects(win.sessionStorage)
  clearCreatedProjects(win.sessionStorage)
  const state = { params: new URLSearchParams("view=timeline"), pushes: [], calls: [], projects: samples(), tasks: [], truncated: false,
    respond: async (path, init) => init?.method === "POST" ? { project: { id: "99" } } : { projects: state.projects, tasks: state.tasks, truncated: state.truncated },
    readOwner: async () => "fixture-owner",
    request: async (path, init, owner) => { state.calls.push({ path, init, owner }); return state.respond(path, init) },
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

const sampleTask=(id,status="pending",scheduled_at=new Date(2026,11,28,16,45).toISOString())=>({id,project_id:"41",title:`期限タスク${id}`,status,scheduled_at,approved_at:null})
const pressed=f=>f.container.querySelector('[aria-label="プロジェクトの状態で絞り込み"] [aria-pressed="true"]')
const panel=f=>f.container.querySelector('[role="dialog"]')

test("timeline link and direct view show active projects with deadlines even without completed_at", async t=>{
  const f=await fixture(t,s=>{s.tasks=[sampleTask("1")]})
  assert.deepEqual([...f.container.querySelectorAll('nav a')].map(a=>a.textContent),["リスト","タイムライン"])
  assert.equal(f.container.querySelector('nav a[aria-current="page"]').textContent,"タイムライン")
  assert.equal(pressed(f).getAttribute("aria-label"),"進行中 2件")
  assert.equal(f.state.calls[0].path,"/api/v1/projects/timeline")
  await f.navigate("/projects?view=list")
  assert.equal(pressed(f).getAttribute("aria-label"),"すべて 3件")
  assert.ok(f.container.querySelector('nav a[href="/projects?view=timeline"]'))
  await f.click('nav a[href="/projects?view=timeline"]')
  assert.equal(f.state.calls.at(-1).path,"/api/v1/projects/timeline")
  assert.ok(f.container.querySelector('[data-task-id="1"]'))
  assert.equal(f.container.querySelector('nav a[href="/projects?view=board"]'),null)
})

test("completed toggle, concentration, unscheduled Tasks and unavailable Project names", async t=>{
  const f=await fixture(t,s=>{s.tasks=[sampleTask("1"),sampleTask("2"),sampleTask("3"),sampleTask("4","approved"),sampleTask("5","pending",null)];s.projects.push({id:"88",name:"進捗不明"})})
  assert.ok(f.container.querySelector('[aria-label="2026-12-28に未完了の期限が3件集中"]'))
  assert.match(f.container.textContent,/期限未設定（1件）/)
  assert.ok(f.container.querySelector('a[href="/projects/88?view=overview"]'))
  assert.equal(f.container.querySelector('[data-task-id="4"]'),null)
  await f.click('input[type="checkbox"]')
  assert.ok(f.container.querySelector('[data-task-id="4"]'))
})

test("date update sends existing PATCH payload, prevents duplicate submissions, then moves immediately",async t=>{
  const task=sampleTask("1")
  const f=await fixture(t,s=>{s.tasks=[task]})
  await f.click('[data-task-id="1"]')
  assert.match(panel(f).textContent,/SNS運用/)
  assert.ok(panel(f).querySelector('a[href="/tasks/1"]'))
  let finish
  f.state.respond=async(path,init)=>init?.method==="PATCH"?new Promise(resolve=>{finish=resolve}):{projects:f.state.projects,tasks:f.state.tasks}
  await f.click('[data-action="plus-day"]')
  assert.equal(panel(f).querySelector('[data-action="plus-day"]').disabled,true)
  await f.click('[data-action="plus-day"]')
  const writes=f.state.calls.filter(c=>c.init?.method==="PATCH")
  assert.equal(writes.length,1);assert.equal(writes[0].path,"/api/v1/tasks/1")
  const payload=JSON.parse(writes[0].init.body).task
  assert.equal(payload.expected_project_id,task.project_id)
  assert.ok(!Object.hasOwn(payload,"project_id"))
  const sent=payload.scheduled_at
  const before=new Date(task.scheduled_at),afterDate=new Date(sent)
  assert.equal(afterDate.getHours(),before.getHours());assert.equal(afterDate.getDate(),before.getDate()+1)
  await act(async()=>finish({task:{...task,scheduled_at:sent}}))
  assert.equal(panel(f).querySelector('input[type="date"]').value,"2026-12-29")
})

test("a minimal timeline response keeps the task title and clearing requires an explicit null", async t => {
  const task = sampleTask("1")
  const f = await fixture(t, s => { s.tasks = [task] })
  await f.click('[data-task-id="1"]')
  const identity = { id: task.id, project_id: task.project_id }
  f.state.respond = async (_path, init) => ({ task: { ...identity, scheduled_at: JSON.parse(init.body).task.scheduled_at } })
  await f.click('[data-action="plus-day"]')
  assert.match(panel(f).textContent, /期限を保存しました/)
  assert.equal(panel(f).querySelector("h2").textContent, task.title)
  assert.equal(panel(f).querySelector('input[type="date"]').value, "2026-12-29")
  f.state.respond = async () => ({ task: identity })
  await f.click('[data-action="clear-deadline"]')
  assert.match(panel(f).textContent, /期限を保存できませんでした/)
  assert.equal(panel(f).querySelector('input[type="date"]').value, "2026-12-29")
  f.state.respond = async () => ({ task: { ...identity, scheduled_at: null } })
  await f.click('[data-action="clear-deadline"]')
  assert.match(panel(f).textContent, /期限を保存しました/)
  assert.equal(panel(f).querySelector('input[type="date"]').value, "")
  assert.equal(panel(f).querySelector("h2").textContent, task.title)
})

test("failed optimistic save restores deadline, shows safe error, offline does not send",async t=>{
  const f=await fixture(t,s=>{s.tasks=[sampleTask("1")]})
  await f.click('[data-task-id="1"]')
  f.state.respond=async()=>{throw Error("private-response-marker")}
  await f.click('[data-action="next-week"]')
  assert.equal(panel(f).querySelector('input[type="date"]').value,"2026-12-28")
  assert.match(panel(f).textContent,/期限を保存できませんでした/)
  assert.doesNotMatch(f.container.textContent,/private-response-marker/)
  const count=f.state.calls.length
  Object.defineProperty(navigator,"onLine",{configurable:true,value:false})
  await f.click('[data-action="clear-deadline"]')
  assert.match(panel(f).textContent,/オフライン/)
  assert.equal(f.state.calls.length,count)
  Object.defineProperty(navigator,"onLine",{configurable:true,value:true})
})

test("unscheduled date input and clearing save UTC midnight and empty scheduled_at",async t=>{
  const task=sampleTask("1","pending",null)
  const f=await fixture(t,s=>{s.tasks=[task];s.respond=async(path,init)=>init?.method==="PATCH"?{task:{...task,scheduled_at:JSON.parse(init.body).task.scheduled_at||null}}:{projects:s.projects,tasks:s.tasks}})
  await f.click('[data-task-id="1"]')
  const input=panel(f).querySelector('input[type="date"]')
  await act(()=>{Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype,"value").set.call(input,"2026-12-30");input.dispatchEvent(new win.Event("input",{bubbles:true}));input.dispatchEvent(new win.Event("change",{bubbles:true}))})
  await f.click('[data-action="save-deadline"]')
  const sent=JSON.parse(f.state.calls.filter(c=>c.init?.method==="PATCH").at(-1).init.body).task.scheduled_at
  assert.equal(new Date(sent).getHours(),0)
  await f.click('[data-action="clear-deadline"]')
  assert.equal(JSON.parse(f.state.calls.filter(c=>c.init?.method==="PATCH").at(-1).init.body).task.scheduled_at,"")
})

test("loading, safe retry, empty Projects and a complete timeline stay distinct",async t=>{
  let finish
  const f=await fixture(t,s=>{s.respond=()=>new Promise(resolve=>{finish=resolve})})
  assert.match(f.container.textContent,/読み込んでいます/)
  await act(async()=>finish({projects:[],tasks:[],truncated:false}))
  assert.match(f.container.textContent,/プロジェクトはまだありません/)
  const fail=await fixture(t,s=>{s.respond=async()=>{throw Error("private-response-marker")}})
  assert.match(fail.container.textContent,/タイムラインを読み込めませんでした/)
  assert.doesNotMatch(fail.container.textContent,/private-response-marker/)
  fail.state.respond=async()=>({projects:samples(),tasks:[],truncated:false})
  await fail.click('[data-action="retry-timeline"]')
  assert.doesNotMatch(fail.container.textContent, /一部のタスクだけ表示しています|取得した範囲/)
  assert.match(fail.container.textContent, /期限付きのタスクはありません。期限未設定のタスクから期限を設定できます。/)
  assert.match(fail.container.querySelector('[aria-label="SNS運用の期限"]').textContent, /期限付きタスクなし/)
  assert.match(fail.container.querySelector("details").textContent, /期限未設定（0件）期限未設定のタスクはありません。/)
})

test("truncated timeline qualifies empty messages when only completed tasks were fetched", async t => {
  const f = await fixture(t, s => {
    s.truncated = true
    s.tasks = [sampleTask("1", "approved")]
  })
  assert.match(f.container.textContent, /一部のタスクだけ表示しています/)
  assert.match(f.container.textContent, /取得した範囲では、表示対象の期限付きタスクはありません。/)
  assert.doesNotMatch(f.container.textContent, /期限未設定のタスクから期限を設定できます/)
  const project = f.container.querySelector('[aria-label="SNS運用の期限"]')
  assert.match(project.textContent, /取得した範囲では、表示対象の期限付きタスクなし/)
  assert.equal(f.container.querySelector("details summary").textContent, "期限未設定（取得した範囲で0件）")
  assert.match(f.container.querySelector("details").textContent, /取得した範囲では、表示対象の期限未設定のタスクはありません。/)
  await f.click('input[type="checkbox"]')
  assert.doesNotMatch(f.container.textContent, /表示対象の期限付きタスクはありません/)
  assert.doesNotMatch(project.textContent, /期限付きタスクなし/)
})

test("legacy second-precision PATCH response acknowledges a millisecond deadline without rolling back",async t=>{
  const task=sampleTask("1","pending",new Date(2026,11,28,16,45,12,123).toISOString())
  const f=await fixture(t,s=>{s.tasks=[task];s.respond=async(path,init)=>init?.method==="PATCH"?{task:{...task,scheduled_at:JSON.parse(init.body).task.scheduled_at.replace(/\.\d{3}Z$/,"Z")}}:{projects:s.projects,tasks:s.tasks}})
  await f.click('[data-task-id="1"]')
  await f.click('[data-action="plus-day"]')
  assert.match(panel(f).textContent,/期限を保存しました/)
  assert.doesNotMatch(panel(f).textContent,/期限を保存できませんでした/)
  await f.click('[data-action="next-week"]')
  assert.equal(new Date(JSON.parse(f.state.calls.filter(c=>c.init?.method==="PATCH").at(-1).init.body).task.scheduled_at).getMilliseconds(),123)
})

test("titles render as text, body fields never appear, and older reads cannot undo an optimistic write",async t=>{
  const task={...sampleTask("1"),title:'<img src=x onerror=alert(1)>',description:'private-body-marker',source_memo_text:'private-memo-marker'}
  const f=await fixture(t,s=>{s.tasks=[task]})
  assert.equal(f.container.querySelector('img'),null)
  assert.doesNotMatch(f.container.textContent,/private-body-marker|private-memo-marker/)
  let finishRead,finishWrite
  f.state.respond=(path,init)=>init?.method==="PATCH"?new Promise(resolve=>{finishWrite=resolve}):new Promise(resolve=>{finishRead=resolve})
  await act(async()=>window.dispatchEvent(new Event('pageshow')))
  // A new read hides the grid, but existing selected Task can still be edited by opening before refresh.
  await act(async()=>finishRead({projects:f.state.projects,tasks:[task],truncated:false}))
  await f.click('[data-task-id="1"]')
  await act(async()=>window.dispatchEvent(new Event('pageshow')))
  await f.click('[data-action="plus-day"]')
  const sent=JSON.parse(f.state.calls.filter(c=>c.init?.method==="PATCH").at(-1).init.body).task.scheduled_at
  await act(async()=>finishRead({projects:f.state.projects,tasks:[task],truncated:false}))
  assert.equal(panel(f).querySelector('input[type="date"]').value,'2026-12-29')
  await act(async()=>finishWrite({task:{...task,scheduled_at:sent}}))
  assert.match(panel(f).textContent,/期限を保存しました/)
})

const flush = sent => act(async () => {
  window.dispatchEvent(new win.CustomEvent(OUTBOX_FLUSHED_EVENT, { detail: { sent, failed: 1, remaining: 1 } }))
})
const reads = f => f.state.calls.filter(call => call.path === "/api/v1/projects/timeline").length
const unavailableError = status => new ApiException(status, { code: "not_found", message: "private-response-marker" })

test("a task moved between visible projects keeps the destination deadline and requires a fresh selection", async t => {
  const task = sampleTask("1", "pending", null)
  const f = await fixture(t, s => { s.tasks = [task] })
  await f.click('[data-task-id="1"]')
  const moved = { ...task, project_id: "43", scheduled_at: new Date(2026,11,29,14).toISOString() }
  f.state.respond = async (path, init) => {
    if (init?.method === "PATCH") {
      const patch = JSON.parse(init.body).task
      if (patch.expected_project_id !== undefined && patch.expected_project_id !== moved.project_id) throw unavailableError(404)
      moved.scheduled_at = patch.scheduled_at
      return { task: moved }
    }
    return { projects: f.state.projects, tasks: [moved], truncated: false }
  }
  await f.click('[data-action="plus-day"]')
  assert.equal(moved.scheduled_at, new Date(2026,11,29,14).toISOString())
  assert.equal(reads(f), 2)
  assert.ok(!panel(f))
  assert.match(f.container.textContent, /利用できません/)
  await f.click('[data-task-id="1"]')
  assert.match(panel(f).textContent, /TaskのないProject/)
  assert.equal(panel(f).querySelector('input[type="date"]').value, "2026-12-29")
})

for (const status of [403, 404]) {
  test("timeline drops unavailable task data before refetch after HTTP " + status, async t => {
    const f = await fixture(t, s => { s.tasks = [sampleTask("1", "pending", null)] })
    await f.click('[data-task-id="1"]')
    let finishRead
    f.state.respond = async (path, init) => {
      if (init?.method === "PATCH") throw unavailableError(status)
      return new Promise(resolve => { finishRead = resolve })
    }
    await f.click('[data-action="plus-day"]')
    assert.ok(!panel(f))
    assert.equal(reads(f), 2)
    assert.match(f.container.textContent, /利用できません/)
    assert.doesNotMatch(f.container.textContent, /期限タスク1|SNS運用|接続を確認|private-response-marker/)
    await act(async () => finishRead({ projects: [], tasks: [], truncated: false }))
    assert.ok(!f.container.querySelector('[data-task-id="1"]'))
    assert.match(f.container.textContent, /プロジェクトはまだありません/)
  })
}

test("timeline keeps the deadline available for retry on a temporary HTTP failure", async t => {
  const f = await fixture(t, s => { s.tasks = [sampleTask("1")] })
  await f.click('[data-task-id="1"]')
  f.state.respond = async () => { throw unavailableError(503) }
  await f.click('[data-action="clear-deadline"]')
  assert.equal(reads(f), 1)
  assert.match(panel(f).textContent, /元の期限に戻しました/)
  assert.equal(panel(f).querySelector('input[type="date"]').value, "2026-12-28")
})

const timelineWrites = f => f.state.calls.filter(c => c.init?.method === "PATCH" && c.path === "/api/v1/tasks/1")

function useOutbox(t) {
  const { IDBFactory } = req("fake-indexeddb")
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: new IDBFactory() })
  t.after(() => { delete globalThis.indexedDB })
}

const queueTransition = (id, scheduled_at, owner = "fixture-owner") => queuePatch(owner, {
  path: "/api/v1/tasks/" + id + "/transition", method: "PATCH",
  body: JSON.stringify({ status: "in_progress", scheduled_at }), idempotencyKey: crypto.randomUUID(),
}, { status: "pending" })

async function tryPlusDay(f) {
  const selector = '[data-action="plus-day"]'
  await f.click(selector)
  // Real IndexedDB transactions settle on later turns, outside the click.
  for (let i = 0; i < 100 && panel(f)?.querySelector(selector)?.disabled; i++)
    await act(async () => { await new Promise(resolve => setImmediate(resolve)) })
  assert.equal(panel(f)?.querySelector(selector)?.disabled, false)
}

// Load the same bundle twice, with separate module state but a shared queue.
function anotherTab() {
  delete req.cache[req.resolve(outfile)]
  return req(outfile)
}

function useLocks(t, request) {
  Object.defineProperty(navigator, "locks", { configurable: true, value: request && { request } })
  t.after(() => { delete navigator.locks })
}

function useSharedLock(t, lock) {
  const locks = new Map()
  useLocks(t, lock === "Web Locks" ? (name, run) => {
    const held = (locks.get(name) ?? Promise.resolve()).then(run)
    locks.set(name, held.catch(() => {}))
    return held
  } : undefined)
  return locks
}

for (const lock of ["Web Locks", "IndexedDB"]) {
  test(`a failed queue read releases the lock for a later retry (${lock})`, { timeout: 5000 }, async t => {
    useOutbox(t)
    useSharedLock(t, lock)
    await queueTransition("1", null)
    let reads = 0, sends = 0
    const deps = {
      readUserId: async () => "fixture-owner",
      store: {
        list: async () => {
          if (++reads === 1) throw new Error("queue unavailable")
          return listOutbox("fixture-owner")
        },
        remove: removeOutbox, markFailed: markOutboxFailed,
      },
      send: async () => { sends++; return { ok: true } },
    }
    await assert.rejects(flushUserOutbox(deps), /queue unavailable/)
    assert.equal(sends, 0)
    await flushUserOutbox(deps)
    assert.equal(sends, 1)
    assert.deepEqual(await listOutbox("fixture-owner"), [])
  })

  for (const deadline of [new Date(2026, 11, 30, 16, 45).toISOString(), null]) {
    test(`two tabs replay one deadline ${deadline ? "change" : "clear"} before a new edit (${lock})`, async t => {
      useOutbox(t)
      const locks = useSharedLock(t, lock)
      await queueTransition("1", deadline)
      const f = await fixture(t, s => { s.tasks = [sampleTask("1")] })
      const delayed = Promise.withResolvers()
      let comparisons = 0, replays = 0
      f.state.respond = async (path, init) => {
        if (path === "/api/v1/projects/timeline") return { projects: f.state.projects, tasks: f.state.tasks }
        if (init?.method !== "PATCH") {
          comparisons++
          return { task: sampleTask("1") }
        }
        const body = JSON.parse(init.body)
        const transition = path.endsWith("/transition")
        if (transition && ++replays > 1) await delayed.promise
        f.state.tasks = [sampleTask("1", "in_progress", transition ? body.scheduled_at : body.task.scheduled_at)]
        return { task: f.state.tasks[0] }
      }
      const drains = [flushUserOutbox(), anotherTab().flushUserOutbox()]
      let saved
      try {
        await act(async () => { await Promise.race(drains) })
        assert.deepEqual(await listOutbox("fixture-owner"), [])
        await f.click('[data-task-id="1"]')
        await tryPlusDay(f)
        assert.match(panel(f).textContent, /期限を保存しました/)
        saved = JSON.parse(timelineWrites(f)[0].init.body).task.scheduled_at
        assert.notEqual(saved, deadline)
      } finally {
        await act(async () => { delayed.resolve(); await Promise.all(drains) })
      }
      assert.equal(f.state.tasks[0].scheduled_at, saved)
      assert.equal(comparisons, 1)
      assert.equal(replays, 1)
      if (lock === "Web Locks") assert.equal(locks.size, 1)
    })
  }
}

test("other tabs invalidate deadlines before removal and refresh their outbox after commit", async t => {
  useOutbox(t)
  useSharedLock(t, "Web Locks")
  const owner = "fixture-owner"
  await queueTransition("1", null)
  const events = []
  // happy-dom caches bound methods on the first access to a storage object.
  t.mock.getter(win, "localStorage", () => ({
    setItem: (key, value) => { events.push([key, value]) },
    removeItem: key => { events.push(["remove", key]) },
  }))
  await flushUserOutbox({
    readUserId: async () => owner,
    store: {
      list: () => listOutbox(owner), markFailed: markOutboxFailed,
      remove: async (id, key) => {
        await removeOutbox(id, key)
        events.push("committed")
      },
    },
    send: async () => ({ ok: true }),
  })
  assert.deepEqual(events, [
    ["renote:task-deadline-synced", "1"], ["remove", "renote:task-deadline-synced"],
    "committed",
    [OUTBOX_FLUSHED_EVENT, "1"], ["remove", OUTBOX_FLUSHED_EVENT],
  ])
})

// A second tab drains the shared queue without sending its window events
// to the tab that still has the previous failure open.
for (const deadline of [new Date(2026, 11, 30, 16, 45).toISOString(), null]) {
  test(`a stale delete cannot unblock a timeline edit while retrying a deadline ${deadline ? "change" : "clear"}`, async t => {
    useOutbox(t)
    const owner = "fixture-owner"
    await queueTransition("1", deadline)
    const [row] = await listOutbox(owner)
    await markOutboxFailed(row.id, "not_found", row.idempotencyKey)
    const [failure] = await listOutbox(owner)
    const f = await fixture(t, s => { s.tasks = [sampleTask("1")] })
    const bar = document.body.appendChild(document.createElement("div"))
    const root = createRoot(bar)
    t.after(async () => { await act(() => root.unmount()); bar.remove() })
    const waitForBar = async pattern => {
      for (let i = 0; i < 100 && !pattern.test(bar.textContent); i++)
        await act(async () => { await new Promise(resolve => setImmediate(resolve)) })
      assert.match(bar.textContent, pattern)
    }
    await act(() => root.render(createElement(OutboxStatusBar, { placement: "inline" })))
    await waitForBar(/削除/)
    const discard = () => [...bar.querySelectorAll("button")].find(button => button.textContent === "削除")
    assert.ok(discard())

    const sender = anotherTab()
    assert.equal(await sender.updateFailedOutbox(failure, "retry"), true)
    const started = Promise.withResolvers(), release = Promise.withResolvers()
    const retry = sender.flushOutbox({
      list: () => sender.listOutbox(owner), remove: sender.removeOutbox, markFailed: sender.markOutboxFailed,
    }, async item => {
      started.resolve()
      await release.promise
      f.state.tasks = [sampleTask("1", "in_progress", JSON.parse(item.body).scheduled_at)]
      return { ok: true }
    })
    try {
      await started.promise
      await act(() => discard().click())
      await waitForBar(/送信待ち 1件/)
      assert.equal(discard(), undefined)
      assert.equal((await listOutbox(owner)).length, 1)
      await f.click('[data-task-id="1"]')
      await tryPlusDay(f)
      assert.equal(timelineWrites(f).length, 0)
      assert.match(panel(f).textContent, /同期/)
    } finally {
      release.resolve()
      await retry
    }
    assert.deepEqual(await listOutbox(owner), [])
    await act(async () => {
      for (const key of ["renote:task-deadline-synced", OUTBOX_FLUSHED_EVENT])
        win.dispatchEvent(new win.StorageEvent("storage", { key, newValue: "1" }))
    })
    await waitForBar(/^$/)
    assert.equal(panel(f), null)
    await f.click('[data-task-id="1"]')
    f.state.respond = async (_path, init) => {
      f.state.tasks = [sampleTask("1", "in_progress", JSON.parse(init.body).task.scheduled_at)]
      return { task: f.state.tasks[0] }
    }
    await tryPlusDay(f)
    assert.match(panel(f).textContent, /期限を保存しました/)
    assert.equal(timelineWrites(f).length, 1)
    const saved = f.state.tasks[0].scheduled_at
    assert.notEqual(saved, deadline)
    await sender.flushUserOutbox()
    assert.equal(f.state.tasks[0].scheduled_at, saved)
  })
}

test("a waiting tab rechecks the owner before reading the queue", async t => {
  useOutbox(t)
  await queueTransition("1", null)
  let owner = "fixture-owner"
  useLocks(t, async (_name, run) => { owner = "other-owner"; await run() })
  let reads = 0, sends = 0
  await flushUserOutbox({
    readUserId: async () => owner,
    store: { list: () => { reads++; return listOutbox("fixture-owner") }, remove: removeOutbox, markFailed: markOutboxFailed },
    send: async () => { sends++; return { ok: true } },
  })
  assert.equal(reads, 0)
  assert.equal(sends, 0)
  assert.equal((await listOutbox("fixture-owner")).length, 1)
})

test("sign-out during the last session check stops the replay", async t => {
  useOutbox(t)
  useSharedLock(t, "Web Locks")
  await queueTransition("1", null)
  const tab = anotherTab()
  let listed = false, sends = 0
  await tab.flushUserOutbox({
    readUserId: async () => {
      if (listed) tab.abortOutboxFlush()
      return "fixture-owner"
    },
    store: {
      list: () => { listed = true; return listOutbox("fixture-owner") },
      remove: removeOutbox, markFailed: markOutboxFailed,
    },
    send: async () => { sends++; return { ok: true } },
  })
  assert.ok(listed)
  assert.equal(sends, 0)
  assert.equal((await listOutbox("fixture-owner")).length, 1)
})

test("a pending deadline and its in-flight replay block the old edit until the batch refreshes", async t => {
  useOutbox(t)
  const next = new Date(2027, 0, 4, 16, 45).toISOString()
  await queueTransition("1", next)
  await queueTransition("2", null)
  const f = await fixture(t, s => { s.tasks = [sampleTask("1")] })
  await f.click('[data-task-id="1"]')
  const blocked = async () => {
    await tryPlusDay(f)
    assert.equal(timelineWrites(f).length, 0)
    assert.equal(panel(f).querySelector('input[type="date"]').value, "2026-12-28")
    assert.match(panel(f).querySelector('[role="alert"]').textContent, /同期/)
  }
  await blocked()
  const first = Promise.withResolvers(), second = Promise.withResolvers()
  const releaseFirst = Promise.withResolvers(), releaseSecond = Promise.withResolvers()
  f.state.respond = async (path, init) => {
    if (path === "/api/v1/projects/timeline") return { projects: f.state.projects, tasks: f.state.tasks }
    if (init?.method !== "PATCH") return { task: sampleTask("1") }
    if (path.endsWith("/transition")) {
      const isFirst = path === "/api/v1/tasks/1/transition"
      if (isFirst) { first.resolve(); await releaseFirst.promise }
      else { second.resolve(); await releaseSecond.promise }
      if (!isFirst) return {}
      f.state.tasks = [sampleTask("1", "in_progress", JSON.parse(init.body).scheduled_at)]
    } else {
      f.state.tasks = [{ ...f.state.tasks[0], scheduled_at: JSON.parse(init.body).task.scheduled_at }]
    }
    return { task: f.state.tasks[0] }
  }
  const sync = flushUserOutbox()
  t.after(async () => {
    releaseFirst.resolve()
    releaseSecond.resolve()
    await sync
  })
  await first.promise
  await blocked()
  releaseFirst.resolve()
  await second.promise
  assert.equal((await listOutbox("fixture-owner")).length, 1)
  await blocked()
  await act(async () => { releaseSecond.resolve(); await sync })
  assert.equal(panel(f), null)
  assert.equal(reads(f), 2)
  await f.click('[data-task-id="1"]')
  assert.equal(panel(f).querySelector('input[type="date"]').value, "2027-01-04")
  await tryPlusDay(f)
  assert.equal(timelineWrites(f).length, 1)
  assert.equal(timelineWrites(f)[0].owner, "fixture-owner")
  await flushUserOutbox()
  assert.equal(f.state.tasks[0].scheduled_at, new Date(2027, 0, 5, 16, 45).toISOString())
})

test("a queued clear still blocks after a status-only edit, unrelated changes do not", async t => {
  useOutbox(t)
  await queueTransition("1", null, "other-owner")
  await queueTransition("11", null)
  await queueTransition("1", undefined)
  const f = await fixture(t, s => { s.tasks = [sampleTask("1")] })
  f.state.respond = async (_path, init) => ({ task: sampleTask("1", "pending", JSON.parse(init.body).task.scheduled_at) })
  await f.click('[data-task-id="1"]')
  await tryPlusDay(f)
  assert.equal(timelineWrites(f).length, 1)
  assert.match(panel(f).textContent, /期限を保存しました/)
  await queueTransition("1", null)
  await queueTransition("1", undefined)
  await tryPlusDay(f)
  assert.equal(timelineWrites(f).length, 1)
  assert.match(panel(f).textContent, /同期/)
  assert.doesNotMatch(panel(f).textContent, /期限を保存しました/)
})

test("a conflicted deadline stays guarded until its queued change is discarded", async t => {
  useOutbox(t)
  await queueTransition("1", null)
  const [queued] = await listOutbox("fixture-owner")
  await markOutboxFailed(queued.id, "conflict", queued.idempotencyKey)
  const f = await fixture(t, s => { s.tasks = [sampleTask("1")] })
  f.state.respond = async (_path, init) => ({ task: sampleTask("1", "pending", JSON.parse(init.body).task.scheduled_at) })
  await f.click('[data-task-id="1"]')
  await tryPlusDay(f)
  assert.equal(timelineWrites(f).length, 0)
  const [conflict] = await listOutbox("fixture-owner")
  assert.equal(await updateFailedOutbox(conflict, "discard"), true)
  await tryPlusDay(f)
  assert.equal(timelineWrites(f).length, 1)
  assert.match(panel(f).textContent, /期限を保存しました/)
})

test("a deadline replay in another tab invalidates the old date exactly once", async t => {
  const f = await fixture(t, s => { s.tasks = [sampleTask("1")] })
  await f.click('[data-task-id="1"]')
  f.state.tasks = [sampleTask("1", "in_progress", null)]
  const pulse = (key, newValue) => act(async () => window.dispatchEvent(new win.StorageEvent("storage", { key, newValue })))
  await pulse("unrelated", "1")
  assert.ok(panel(f))
  await pulse("renote:task-deadline-synced", "1")
  await pulse("renote:task-deadline-synced", null)
  assert.equal(reads(f), 2)
  assert.equal(panel(f), null)
  await f.click('[data-task-id="1"]')
  assert.equal(panel(f).querySelector('input[type="date"]').value, "")
})

test("a successful sync during the owner check cancels the stale save and reloads once", async t => {
  const f = await fixture(t, s => { s.tasks = [sampleTask("1")] })
  await f.click('[data-task-id="1"]')
  const owner = Promise.withResolvers()
  f.state.readOwner = () => owner.promise
  await f.click('[data-action="plus-day"]')
  await flush(1)
  await act(async () => owner.resolve("fixture-owner"))
  assert.equal(timelineWrites(f).length, 0)
  assert.equal(reads(f), 2)
  assert.equal(panel(f), null)
  assert.match(f.container.textContent, /選び直して/)
})

test("a failed queue lookup does not send or display local details", async t => {
  useOutbox(t)
  const f = await fixture(t, s => { s.tasks = [sampleTask("1")] })
  await f.click('[data-task-id="1"]')
  indexedDB.open = () => { throw Error("private-storage-marker") }
  await tryPlusDay(f)
  assert.equal(timelineWrites(f).length, 0)
  assert.match(panel(f).textContent, /確認できません/)
  assert.doesNotMatch(panel(f).textContent, /private-storage-marker/)
})

test("an offline attempt clears the previous success without sending again", async t => {
  const f = await fixture(t, s => { s.tasks = [sampleTask("1")] })
  f.state.respond = async (_path, init) => ({ task: sampleTask("1", "pending", JSON.parse(init.body).task.scheduled_at) })
  await f.click('[data-task-id="1"]')
  await f.click('[data-action="plus-day"]')
  assert.match(panel(f).textContent, /期限を保存しました/)
  Object.defineProperty(navigator, "onLine", { configurable: true, value: false })
  t.after(() => Object.defineProperty(navigator, "onLine", { configurable: true, value: true }))
  await f.click('[data-action="next-week"]')
  assert.match(panel(f).textContent, /オフライン/)
  assert.doesNotMatch(panel(f).textContent, /期限を保存しました/)
  assert.equal(timelineWrites(f).length, 1)
})

test("successful outbox flush invalidates the selected deadline, failed-only flush does not", async t => {
  const f = await fixture(t, s => { s.tasks = [sampleTask("1")] })
  await f.click('[data-task-id="1"]')
  await flush(0)
  assert.equal(reads(f), 1)
  assert.ok(panel(f))
  let finishRead
  f.state.respond = () => new Promise(resolve => { finishRead = resolve })
  await flush(1)
  assert.equal(reads(f), 2)
  assert.ok(!panel(f))
  const fresh = sampleTask("1", "pending", new Date(2026,11,30,13).toISOString())
  await act(async () => finishRead({ projects: f.state.projects, tasks: [fresh], truncated: false }))
  await f.click('[data-task-id="1"]')
  assert.equal(panel(f).querySelector('input[type="date"]').value, "2026-12-30")
})

test("outbox successes during a pending deadline write cause one reload after it settles", async t => {
  const task = sampleTask("1")
  const f = await fixture(t, s => { s.tasks = [task] })
  await f.click('[data-task-id="1"]')
  let finishWrite
  f.state.respond = (path, init) => {
    if (init?.method === "PATCH") return new Promise(resolve => {
      finishWrite = () => resolve({ task: { ...task, scheduled_at: JSON.parse(init.body).task.scheduled_at } })
    })
    return { projects: f.state.projects, tasks: [{ ...task, scheduled_at: null }], truncated: false }
  }
  await f.click('[data-action="plus-day"]')
  await flush(1)
  await flush(2)
  assert.equal(reads(f), 1)
  assert.ok(panel(f).querySelector('[data-action="plus-day"]').disabled)
  await act(async () => finishWrite())
  assert.equal(reads(f), 2)
  assert.ok(!panel(f))
  assert.match(f.container.textContent, /期限未設定（1件）/)
})

for (const timing of ["before", "after"]) {
  test(`deadline failure remains visible when outbox sync succeeds ${timing} the 503 response`, async t => {
    const f = await fixture(t, s => { s.tasks = [sampleTask("1")] })
    await f.click('[data-task-id="1"]')
    let failWrite, finishRead
    f.state.respond = (_path, init) => init?.method === "PATCH"
      ? new Promise((_, reject) => { failWrite = reject })
      : new Promise(resolve => { finishRead = resolve })
    await f.click('[data-action="plus-day"]')
    if (timing === "before") await flush(1)
    assert.equal(reads(f), 1)
    await act(async () => failWrite(unavailableError(503)))
    if (timing === "after") {
      assert.match(panel(f).textContent, /元の期限に戻しました/)
      await flush(1)
    }
    assert.equal(reads(f), 2)
    assert.ok(!panel(f))
    const fresh = sampleTask("1", "pending", new Date(2026,11,30,13).toISOString())
    await act(async () => finishRead({ projects: f.state.projects, tasks: [fresh], truncated: false }))
    const alert = f.container.querySelector('[role="alert"]')
    assert.ok(alert)
    assert.match(alert.textContent, /期限を保存できませんでした/)
    assert.match(alert.textContent, /選び直して/)
    assert.doesNotMatch(f.container.textContent, /private-response-marker|元の期限に戻しました|利用できません/)
    await f.click('[data-task-id="1"]')
    assert.equal(panel(f).querySelector('input[type="date"]').value, "2026-12-30")
    assert.equal(f.container.querySelector('[role="alert"]'), null)
  })
}

const rangeSelect = f => f.container.querySelector('select[aria-label="タイムラインの表示範囲"]')
async function selectRange(f, value) {
  const select = rangeSelect(f)
  assert.ok(select)
  await act(async () => {
    select.value = value
    select.dispatchEvent(new win.Event("change", { bubbles: true }))
  })
}

test("range dropdown changes the displayed days without resetting filters or fetching again", async t => {
  const f = await fixture(t)
  const select = rangeSelect(f)
  assert.ok(select)
  assert.equal(select.value, "2w")
  assert.deepEqual([...select.options].map(option => [option.value, option.textContent]), [
    ["2w", "2週間"], ["1m", "1か月"], ["3m", "3か月"],
  ])
  await f.click('button[aria-label="すべて 3件"]')
  await f.click('input[type="checkbox"]')
  const calls = f.state.calls.length
  for (const [value, min, max] of [["1m", 28, 31], ["3m", 89, 92], ["2w", 14, 14]]) {
    await selectRange(f, value)
    const days = f.container.querySelector('[aria-current="date"]').parentElement.children.length
    assert.ok(days >= min && days <= max, `${value}: ${days} days`)
    assert.equal(pressed(f).getAttribute("aria-label"), "すべて 3件")
    assert.equal(f.container.querySelector('input[type="checkbox"]').checked, true)
    assert.equal(f.state.calls.length, calls)
  }
})

test("desktop advances the date marker at midnight without moving a manually scrolled timeline", async t => {
  const intervals = t.mock.method(win, "setInterval")
  const f = await fixture(t)
  const tick = intervals.mock.calls.find(call => call.arguments[1] === 60_000)?.arguments[0]
  assert.ok(tick)
  const grid = f.container.querySelector('[aria-label="横軸タイムライン"]')
  Object.defineProperty(grid, "clientWidth", { value: 1000, configurable: true })
  await selectRange(f, "3m")
  const marker = () => grid.querySelector('[aria-current="date"]')?.textContent
  assert.match(marker(), /12\/29/)
  grid.scrollLeft = 3100
  t.mock.timers.setTime(new Date(2026, 11, 30).getTime())
  await act(() => tick())
  assert.match(marker(), /12\/30/)
  assert.equal(grid.scrollLeft, 3100)
})

test("desktop marks today without a Today button and brings it into view when navigating back", async t => {
  const f = await fixture(t)
  assert.ok(![...f.container.querySelectorAll("button")].some(el => el.textContent === "今日"))
  const clickText = async text => {
    const button = [...f.container.querySelectorAll("button")].find(el => el.textContent === text)
    await act(async () => button.click())
  }
  const grid = f.container.querySelector('[aria-label="横軸タイムライン"]')
  Object.defineProperty(grid, "clientWidth", { value: 1000, configurable: true })
  const assertTodayVisible = () => {
    const column = grid.querySelector('[aria-current="date"]')
    assert.ok(column)
    const index = [...column.parentElement.children].indexOf(column)
    const left = 224 + index * 44 - grid.scrollLeft
    assert.ok(left >= 224 && left + 44 <= grid.clientWidth)
  }
  grid.scrollLeft = 600
  await selectRange(f, "3m")
  assertTodayVisible()
  grid.scrollLeft = 2900
  await f.click('input[type="checkbox"]')
  assert.equal(grid.scrollLeft, 2900)
  await clickText("次へ")
  assert.equal(grid.scrollLeft, 0)
  assert.equal(grid.querySelector('[aria-current="date"]'), null)
  await clickText("前へ")
  assertTodayVisible()
  assert.equal(rangeSelect(f).value, "3m")
})

async function mobileFixture(t, setup) {
  win.happyDOM.setViewport({ width: 375, height: 812 })
  const f = await fixture(t, setup)
  t.after(() => win.happyDOM.setViewport({ width: 1024, height: 768 }))
  return f
}

for (const truncated of [true, false]) {
  test(`mobile project rows qualify missing deadlines only for partial results (truncated=${truncated})`, async t => {
    const f = await mobileFixture(t, s => {
      s.truncated = truncated
      s.tasks = [sampleTask("1", "pending", new Date(2026, 11, 21, 12).toISOString())]
    })
    const row = f.container.querySelector('[data-mobile-project="41"]')
    assert.match(row.textContent, /期間内の期限なし/)
    assert.equal(row.textContent.includes("取得した範囲では期間内の期限なし"), truncated)

    await act(() => [...f.container.querySelectorAll("button")].find(el => el.textContent === "前へ").click())
    assert.ok(row.querySelector("[data-deadline-marker]"))
    assert.doesNotMatch(row.textContent, /期間内の期限なし/)
  })
}

test("mobile project rows expand independently and edit dated and unscheduled tasks without a second grid", async t => {
  const f = await mobileFixture(t, s => {
    const due = new Date().toISOString()
    s.tasks = [sampleTask("1","pending",due), sampleTask("2","pending",null),
      { ...sampleTask("3","pending",due), project_id:"43" }, sampleTask("4","pending",due)]
  })
  const row = id => f.container.querySelector('[data-mobile-project="' + id + '"]')
  assert.ok(!f.container.querySelector('[aria-label="横軸タイムライン"]'))
  assert.equal(row(41).getAttribute("aria-expanded"), "false")
  assert.equal(f.container.querySelector('[data-task-id="1"]'), null)
  assert.equal(f.container.querySelectorAll('[data-deadline-marker]').length, 2)
  assert.match(f.container.textContent, /3件集中/)
  await f.click('[data-mobile-project="41"]')
  assert.equal(row(41).getAttribute("aria-expanded"), "true")
  assert.ok(document.getElementById(row(41).getAttribute("aria-controls")).querySelector('[data-task-id="1"]'))
  assert.ok(f.container.querySelector('[data-task-id="2"]'))
  assert.equal(f.container.querySelector('[data-task-id="3"]'), null)
  await f.click('[data-mobile-project="43"]')
  assert.ok(f.container.querySelector('[data-task-id="3"]'))
  await f.click('[data-mobile-project="43"]')
  assert.equal(f.container.querySelector('[data-task-id="3"]'), null)
  assert.equal(f.state.calls.length, 1)
  await f.click('[data-task-id="1"]')
  assert.equal(panel(f).querySelector("h2").textContent, "期限タスク1")
  f.state.respond = async (_path, init) => ({
    task: { ...f.state.tasks[0], scheduled_at: JSON.parse(init.body).task.scheduled_at || null },
  })
  await f.click('[data-action="plus-day"]')
  assert.ok(row(41).querySelector('[data-deadline-marker="2026-12-30"]'))
  assert.doesNotMatch(f.container.textContent, /3件集中/)
  await f.click('[data-action="clear-deadline"]')
  assert.equal(row(41).getAttribute("aria-expanded"), "true")
  assert.match(row(41).textContent, /期限未設定 2件/)
  assert.equal(row(41).querySelectorAll("[data-deadline-marker]").length, 1)
})

test("mobile timeline summarizes many crowded days above projects and respects month boundaries", async t => {
  const f = await mobileFixture(t, s => {
    s.tasks = Array.from({ length: 12 }, (_, i) => sampleTask(String(i), "pending",
      new Date(2026, 11, 29 + Math.floor(i / 3), 10).toISOString()))
  })
  const chart = f.container.querySelector('[aria-label="プロジェクトごとのタイムライン"]')
  assert.match(chart.querySelector("summary").textContent, /4日/)
  assert.equal(chart.querySelector("details").open, false)
  await selectRange(f, "1m")
  assert.match(chart.querySelector("summary").textContent, /3日/)
  assert.equal(chart.querySelectorAll("[data-deadline-marker]").length, 3)
  await selectRange(f, "3m")
  assert.match(chart.textContent, /12月1月2月/)
  assert.equal(chart.querySelectorAll("[data-deadline-marker]").length, 4)
  await selectRange(f, "1m")
  for (let i = 0; i < 2; i++) await act(() => [...f.container.querySelectorAll("button")].find(el => el.textContent === "次へ").click())
  // Keep the last February label readable on narrow screens.
  assert.match(chart.textContent, /21–28/)
})

test("mobile period arrows keep filters and tasks without fetching or showing a Today button", async t => {
  const f = await mobileFixture(t, s => {
    s.tasks = [sampleTask("1","pending","2099-03-01T12:00:00Z"), sampleTask("2","approved")]
  })
  const toggle = f.container.querySelector('[aria-controls="timeline-filters"]')
  assert.ok(toggle)
  assert.equal(toggle.getAttribute("aria-expanded"), "false")
  await act(() => toggle.click())
  assert.equal(toggle.getAttribute("aria-expanded"), "true")
  await f.click('button[aria-label="すべて 3件"]')
  await f.click('input[type="checkbox"]')
  await act(() => toggle.click())
  await f.click('[data-mobile-project="41"]')
  assert.ok(![...f.container.querySelectorAll("button")].some(el => el.textContent === "今日"))
  const chart = f.container.querySelector('[aria-label="プロジェクトごとのタイムライン"]')
  assert.ok(chart.querySelector('[aria-current="date"]'))
  for (const range of ["1m","3m","2w"]) {
    await selectRange(f,range)
    const dates = f.container.querySelector('p[aria-live="polite"]').textContent
    for (const text of ["次へ","前へ"]) await act(() => [...f.container.querySelectorAll("button")].find(el => el.textContent === text).click())
    assert.equal(f.container.querySelector('p[aria-live="polite"]').textContent, dates)
    assert.equal(rangeSelect(f).value, range)
    assert.ok(f.container.querySelector('[data-task-id="1"]'))
    assert.ok(f.container.querySelector('[data-task-id="2"]'))
    assert.equal(pressed(f).getAttribute("aria-label"), "すべて 3件")
  }
  assert.equal(f.state.calls.length, 1)
})
