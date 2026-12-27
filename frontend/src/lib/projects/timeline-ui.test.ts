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
  "next/link": "import React from 'react';export default function Link({children,href,...props}){return React.createElement('a',{...props,href,onClick:e=>{e.preventDefault();globalThis.__listFixture.navigate(href)}},children)}",
  "next/navigation": "export const useSearchParams=()=>globalThis.__listFixture.params;export const useRouter=()=>({push:href=>globalThis.__listFixture.pushes.push(href)})",
  "@/lib/api/client": "export const apiFetch=(...args)=>globalThis.__listFixture.request(...args);export const apiFetchForOwner=(path,_owner,init)=>globalThis.__listFixture.request(path,init);export const readFreshBrowserSessionUserId=async()=>'fixture-owner';export class ApiException extends Error{constructor(status,error){super(error.message);this.status=status;this.error=error}};export const readPersistedBrowserSessionUserId=readFreshBrowserSessionUserId;export const isSessionMismatchError=()=>false;",
}
await build({
  absWorkingDir: frontend, outfile, platform: "node", format: "cjs", bundle: true, logLevel: "silent",
  stdin: { contents: "export{ApiException}from'@/lib/api/client';export{OUTBOX_FLUSHED_EVENT}from'./src/lib/pwa/outbox-sync';export{act,createElement}from'react';export{createRoot}from'react-dom/client';export{ProjectHomeClient}from'./src/components/projects/ProjectHomeClient';export{deleteProject}from'./src/lib/api/projects';export{clearDeletedProjects}from'./src/lib/projects/deleted-projects';export{clearCreatedProjects}from'./src/lib/projects/created-projects'", resolveDir: frontend, loader: "tsx" },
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
const { ApiException, OUTBOX_FLUSHED_EVENT, act, createElement, createRoot, ProjectHomeClient, clearDeletedProjects, clearCreatedProjects } = createRequire(import.meta.url)(outfile)
after(() => { stop(); win.happyDOM.close(); rmSync(directory, { recursive: true, force: true }) })
const sample = (id, name, total, completed, date = null) => ({ id, name, total_task_count: total, completed_task_count: completed, nearest_scheduled_at: date })
const samples = () => [sample("41", "SNS運用", 6, 2, "2026-11-23T03:00:00Z"), sample("42", "公開を終える", 2, 2), sample("43", "TaskのないProject", 0, 0)]
async function fixture(t, setup = () => {}) {
  clearDeletedProjects(win.sessionStorage)
  clearCreatedProjects(win.sessionStorage)
  const state = { params: new URLSearchParams("view=timeline"), pushes: [], calls: [], projects: samples(), tasks: [], truncated: false,
    respond: async (path, init) => init?.method === "POST" ? { project: { id: "99" } } : { projects: state.projects, tasks: state.tasks, truncated: state.truncated },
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

const sampleTask=(id,status="pending",scheduled_at=new Date(2026,11,28,16,45).toISOString())=>({id,project_id:"41",title:`期限タスク${id}`,status,scheduled_at,approved_at:null})
const pressed=f=>f.container.querySelector('[aria-label="プロジェクトの状態で絞り込み"] [aria-pressed="true"]')
const panel=f=>f.container.querySelector('[role="dialog"]')

test("timeline link and direct view use active default without changing list/board defaults", async t=>{
  const f=await fixture(t)
  assert.equal(f.container.querySelector('nav a[aria-current="page"]').textContent,"タイムライン")
  assert.equal(pressed(f).getAttribute("aria-label"),"進行中 2件")
  assert.equal(f.state.calls[0].path,"/api/v1/projects/timeline")
  await f.navigate("/projects?view=list")
  assert.equal(pressed(f).getAttribute("aria-label"),"すべて 3件")
  assert.ok(f.container.querySelector('nav a[href="/projects?view=timeline"]'))
  await f.navigate("/projects?view=board")
  assert.ok(f.container.querySelector('[aria-label="プロジェクトボード"]'))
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

test("loading, safe retry, empty Projects and truncation stay distinct",async t=>{
  let finish
  const f=await fixture(t,s=>{s.respond=()=>new Promise(resolve=>{finish=resolve})})
  assert.match(f.container.textContent,/読み込んでいます/)
  await act(async()=>finish({projects:[],tasks:[],truncated:false}))
  assert.match(f.container.textContent,/プロジェクトはまだありません/)
  const fail=await fixture(t,s=>{s.respond=async()=>{throw Error("private-response-marker")}})
  assert.match(fail.container.textContent,/タイムラインを読み込めませんでした/)
  assert.doesNotMatch(fail.container.textContent,/private-response-marker/)
  fail.state.respond=async()=>({projects:samples(),tasks:[],truncated:true})
  await fail.click('[data-action="retry-timeline"]')
  assert.match(fail.container.textContent,/一部のタスクだけ表示しています/)
  assert.match(fail.container.textContent,/期限付きのタスクはありません/)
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

test("Today repositions the three-month grid even when the period is unchanged", async t => {
  const f = await fixture(t)
  const clickText = async text => {
    const button = [...f.container.querySelectorAll("button")].find(el => el.textContent === text)
    await act(async () => button.click())
  }
  await clickText("3か月")
  const grid = f.container.querySelector('[aria-label="横軸タイムライン"]')
  Object.defineProperty(grid, "clientWidth", { value: 1000, configurable: true })
  for (const changePeriod of [false, true, false]) {
    if (changePeriod) await clickText("次へ")
    grid.scrollLeft = 2900
    await clickText("今日")
    const column = grid.querySelector('[aria-current="date"]')
    assert.ok(column)
    const index = [...column.parentElement.children].indexOf(column)
    const left = 224 + index * 44 - grid.scrollLeft
    assert.ok(left >= 224 && left + 44 <= grid.clientWidth)
  }
})
