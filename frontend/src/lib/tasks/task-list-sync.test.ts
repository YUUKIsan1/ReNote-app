import assert from "node:assert/strict"
import { after, test } from "node:test"
import { createRequire } from "node:module"
import { mkdtempSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { fileURLToPath } from "node:url"
import { IDBFactory } from "fake-indexeddb"
import { readCachedResponse, remember } from "../pwa/offline-views.ts"
import { enqueueOutbox } from "../pwa/outbox.ts"

const frontend = fileURLToPath(new URL("../../../", import.meta.url))
const req = createRequire(join(frontend, "package.json"))
const { build, stop } = req("esbuild")
const { Window } = req("happy-dom")
const dir = mkdtempSync(join(tmpdir(), "renote-task-list-sync-"))
const mocks = {
  "next/link": `import React from 'react';export default function Link({children,prefetch,onNavigate,replace,scroll,...props}){
    if(onNavigate) props.onClick=event=>{
      onNavigate(event)
      if(!event.defaultPrevented) globalThis.__taskSync.router[replace?'replace':'push'](props.href)
      event.preventDefault()
    }
    return React.createElement('a',props,children)
  }`,
  "next/navigation": `export const useRouter=()=>globalThis.__taskSync.router;export const useSearchParams=()=>globalThis.__taskSync.params;export const usePathname=()=>'/tasks';`,
  "@/lib/api/client": `export class ApiException extends Error{};export const apiFetch=(...args)=>globalThis.__taskSync.api(...args);export const apiFetchForOwner=apiFetch;export const readFreshBrowserSessionUserId=async()=>'fixture-owner';export const readPersistedBrowserSessionUserId=async()=>'fixture-owner';export const userFacingApiError=(e)=>e.message;`,
  "@/lib/supabase/client": `export const createSupabaseBrowserClient=()=>({auth:{onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})}})`,
  "@/lib/pwa/outbox-sync": `export const createWithOfflineQueue=(_request,send)=>send('fixture-idempotency');`,
  "@/lib/api/projects": `export const fetchProjects=async()=>[];export const fetchProject=async(id)=>globalThis.__taskSync.project(id);export const fetchProjectTasks=(id,filters)=>globalThis.__taskSync.projectTasks(id,filters);export const fetchProjectInbox=(id)=>globalThis.__taskSync.projectInbox(id);export const updateProject=async()=>{throw Error('not used')};export const updateProjectBoardOrder=(id,body)=>globalThis.__taskSync.boardOrder(id,body);`,
  "@/components/projects/ProjectShell": `import React from 'react';import{useOptionalProjectDetail}from'@/components/projects/ProjectDetailProvider';export const ProjectShell=({children})=>{const d=useOptionalProjectDetail();return React.createElement('div',null,d?.error?React.createElement('p',{role:'alert'},d.error):null,children)};export const OutcomeLine=({initialValue})=>React.createElement('p',null,initialValue);`,
  "@/components/projects/ProjectProgressSummary": `export const ProjectProgressSummary=()=>null;`,
  "@/components/common/ConfirmDialogProvider": `export const useConfirmDialog=()=>async()=>{globalThis.__taskSync.confirmCalls++;return globalThis.__taskSync.confirm};`,
  "@/components/projects/ProjectStatusOptionsContext": `export const useOptionalProjectStatusOptions=()=>null;`,
  "@/lib/last-visited": `export const recordEntityVisit=()=>{};export const dropVisitedEntity=()=>{};`,
  "@/lib/product-events": `export const trackProjectRevisited=()=>{};`,
  "@/lib/api/calendar": `export const fetchCalendar=async()=>{globalThis.__taskSync.calendarReads++;return globalThis.__taskSync.calendarData};export const chooseCalendarEventSlot=()=>{};export const respondToCalendarEvent=()=>{};export const updateCalendarEvent=async()=>{globalThis.__taskSync.calendarWrites++;return {}};`,
  "@/lib/api/documents": `export const fetchDocumentPage=async()=>({documents:globalThis.__taskSync.availableDocuments??[],next_cursor:null});export const fetchDocuments=async()=>{globalThis.__taskSync.documentReads++;return globalThis.__taskSync.availableDocuments??[]};`,
  "@/lib/api/google-calendar": `export const fetchGoogleCalendarConnectionShared=async()=>{globalThis.__taskSync.googleConnectionReads++;return {connected:true}};export const fetchGoogleCalendarEvents=async()=>{globalThis.__taskSync.googleEventReads++;return []};`,
  "@/components/calendar/CalendarTimeline": `import React from 'react';export const DayTimeline=({events,onEditEvent})=>events.filter(e=>e.can_edit).map(e=>React.createElement('button',{key:e.id,onClick:()=>onEditEvent(e)},'合成予定を編集'));`,
  "@/components/calendar/GoogleCalendarEventPanel": `export const GoogleCalendarEventPanel=()=>null;`,
  "@/components/calendar/SharedEventPanel": `export const SharedEventPanel=()=>null;`,
  "@/components/calendar/EventEditPanel": `import React from 'react';export const EditEventPanel=({onSubmit})=>React.createElement('button',{onClick:onSubmit},'合成予定を保存');export const dateTimeInputValue=value=>value;`,
}
await build({
  absWorkingDir: frontend, outfile: join(dir, "fixture.cjs"), platform: "node", format: "cjs", bundle: true, logLevel: "silent",
  stdin: {
    contents: `export{act,createElement}from'react';export{createRoot}from'react-dom/client';export{TodayTasksPage}from'./src/components/dashboard/TodayTasksPage';export{TodayHome}from'./src/components/dashboard/TodayHome';export{WorkListSurface}from'./src/components/tasks/WorkListSurface';export{EditTaskClient}from'./src/components/tasks/EditTaskClient';export{TaskDetailClient}from'./src/components/tasks/TaskDetailClient';export{TaskListItem}from'./src/components/tasks/TaskListItem';export{TaskDetailDialog}from'./src/components/tasks/TaskDetailDialog';export{ProjectInboxClient}from'./src/components/projects/ProjectInboxClient';export{ProjectBoardClient}from'./src/components/projects/ProjectBoardClient';export{ProjectOverviewClient}from'./src/components/projects/ProjectOverviewClient';export{DocumentRemainingTasksPanel}from'./src/components/documents/DocumentRemainingTasksPanel';export{createTask,transitionTask}from'./src/lib/api/tasks';export{TaskStatusPicker}from'./src/components/tasks/TaskStatusBadge';`,
    resolveDir: frontend, loader: "tsx",
  },
  plugins: [{ name: "task-sync-boundaries", setup(b) {
    b.onResolve({ filter: /^(?:react|react-dom)(?:\/.*)?$/ }, a => ({ path: req.resolve(a.path), external: true }))
    b.onResolve({ filter: /.*/ }, a => Object.hasOwn(mocks, a.path) ? { path: a.path, namespace: "mock" } : undefined)
    b.onLoad({ filter: /.*/, namespace: "mock" }, a => ({ contents: mocks[a.path], loader: "js", resolveDir: frontend }))
  } }],
})
const win = new Window({ url: "https://app.example/tasks" })
for (const name of ["document", "navigator", "HTMLElement", "HTMLSelectElement", "Element", "Node", "Event", "MouseEvent", "sessionStorage", "localStorage"])
  Object.defineProperty(globalThis, name, { configurable: true, value: win[name] })
Object.defineProperty(globalThis, "window", { configurable: true, value: win })
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const { act, createElement, createRoot, TodayTasksPage, TodayHome, WorkListSurface, EditTaskClient, TaskDetailClient, TaskListItem, TaskDetailDialog, ProjectInboxClient, ProjectBoardClient, ProjectOverviewClient, DocumentRemainingTasksPanel, createTask, transitionTask, TaskStatusPicker } = createRequire(import.meta.url)(join(dir, "fixture.cjs"))
after(() => { stop(); win.happyDOM.close(); rmSync(dir, { recursive: true, force: true }) })

function deferred() {
  let resolve!: (value?: unknown) => void
  const promise = new Promise(r => { resolve = r })
  return { promise, resolve }
}

async function fixture(t, component = TodayTasksPage, props = {}, setup = () => {}) {
  let task = {
    id: "41", title: "同期確認用Task", status: "pending", status_option: null,
    delegation_type: "other", revision_count: 0, board_position: 0, time_budget_minutes: 15,
    created_at: "2026-10-28T00:00:00Z", scheduled_at: null, approved_at: null,
    project_id: null, project_name: null, labels: [], source_memo: null,
  }
  const state = {
    params: new URLSearchParams(), paths: [], router: { refresh() {}, push(path) { state.paths.push(path) }, replace() {} },
    reads: 0, writes: 0, ignoreTransitionDeadline: false, pendingWrite: null, pendingRead: null, failWrite: false, failRead: false,
    boardWrites: 0, pendingBoardWrite: null, statusOptions: [], failProject: false,
    metadataWrites: [], pendingMetadata: null, failMetadata: false, creates: [],
    patchTask: (patch) => { task = { ...task, ...patch } },
    documentCreates: 0, documentTaskPatch: {}, confirm: false, confirmCalls: 0, mismatchStatus: false, mismatchOption: false, calendarReads: 0, documentReads: 0, googleConnectionReads: 0, googleEventReads: 0,
    calendarWrites: 0, calendarData: { events: [], lists: [] },
    snapshotTask: () => structuredClone(task),
    api: async (path, options = {}) => {
      if (path === "/api/v1/tasks" && options.method === "POST") {
        const input = JSON.parse(options.body).task
        state.creates.push(input)
        return { task: { ...task, ...input, id: "42", ...state.createdTaskOverride } }
      }
      if (path.endsWith("/transition")) {
        state.writes++
        if (state.pendingWrite) await state.pendingWrite.promise
        if (state.failWrite) throw Error("状態を保存できませんでした")
        const body = JSON.parse(options.body)
        const option = state.statusOptions.find(item => item.id === body.status_option_id)
        if (task.project_id && state.statusOptions.length > 0 && !option) throw Error("Projectのステータス選択肢が指定されていません")
        task = { ...task, status: body.status, status_option: option ?? null, ...(!state.ignoreTransitionDeadline && Object.hasOwn(body, "scheduled_at") ? { scheduled_at: body.scheduled_at } : {}) }
        return { task: structuredClone(state.mismatchStatus ? {...task, status: "pending", status_option: null} : state.mismatchOption ? {...task, status_option: null} : task) }
      }
      if (path.endsWith("/create_document") || path.endsWith("/link_document")) {
        task = {...task, ...state.documentTaskPatch, related_documents:[{id:"91",title:"関連Doc",document_type:"article"}]}
        if (path.endsWith("/create_document")) {state.documentCreates++; return {document:{id:"91"},task:structuredClone(task)}}
        return {task:structuredClone(task)}
      }
      if (path === "/api/v1/tasks/41" && options.method === "PATCH") {
        const input = JSON.parse(options.body).task
        state.metadataWrites.push(input)
        if (state.pendingMetadata) await state.pendingMetadata.promise
        if (state.failMetadata) throw Error("メタデータの保存失敗")
        const patch = { ...input }
        if (Object.hasOwn(input, "scheduled_at")) patch.scheduled_at = input.scheduled_at ? new Date(input.scheduled_at.endsWith("Z") ? input.scheduled_at : input.scheduled_at + "Z").toISOString() : null
        task = { ...task, ...patch }
        return { task: structuredClone(task) }
      }
      if (path === "/api/v1/tasks/41") {
        if (state.failDetailRead) throw Error("再取得できませんでした")
        const snapshot = structuredClone(task)
        if (state.pendingDetailRead) { const pending = state.pendingDetailRead; state.pendingDetailRead = null; await pending.promise }
        return { task: snapshot }
      }
      state.reads++
      if (state.failRead) throw Error("作業を読み込めませんでした")
      const tasks = path.includes("incomplete=true") && task.status === "approved" ? [] : [structuredClone(task)]
      if (state.pendingRead) {
        const pending = state.pendingRead
        state.pendingRead = null
        await pending.promise
      }
      return { tasks }
    },
    projectTasks: async () => {
      state.reads++
      return { project:{id:"12"}, tasks: [structuredClone(task)], status_options: [], next_cursor: null }
    },
    project: async () => {
      if (state.pendingProject) {
        const pending = state.pendingProject
        state.pendingProject = null
        await pending.promise
      }
      if (state.failProject) throw Error("プロジェクトを読み込めませんでした")
      return {
      id: "12", name: "同期確認Project", outcome: "", description: "", status_options: structuredClone(state.statusOptions),
      task_counts_by_status: { [task.status]: 1 }, created_at: "2026-10-01T00:00:00Z", updated_at: "2026-10-28T00:00:00Z",
      }
    },
    boardOrder: async (_id, body) => {
      state.boardWrites++
      const status = { needs_judgment: "waiting_approval", in_motion: "in_progress", archived: "approved" }[body.target_section_key]
      if (state.pendingBoardWrite) await state.pendingBoardWrite.promise
      task = { ...task, status }
      return structuredClone(task)
    },
    projectInbox: async () => {
      state.reads++
      const read = { project: { id: "12", name: "同期確認Project", outcome: "", status_options: structuredClone(state.statusOptions) }, sections: [
        { key: "needs_judgment", label: "要判断", tasks: [] },
        { key: "in_motion", label: "進行中", tasks: ["pending", "in_progress", "failed"].includes(task.status) ? [structuredClone(task)] : [] },
        { key: "archived", label: "保管済み", tasks: task.status === "approved" ? [structuredClone(task)] : [] },
      ] }
      if (state.pendingRead) {
        const pending = state.pendingRead
        state.pendingRead = null
        await pending.promise
      }
      if (state.failRead) throw Error("プロジェクトを読み込めませんでした")
      return read
    },
  }
  setup(state)
  globalThis.__taskSync = state
  const list = document.createElement("div"), detail = document.createElement("div")
  document.body.append(list, detail)
  const root = createRoot(list), detailRoot = createRoot(detail)
  const close = () => detailRoot.render(null)
  t.after(async () => { await act(() => { root.unmount(); detailRoot.unmount() }); list.remove(); detail.remove() })
  await act(async () => root.render(createElement(component, props)))
  async function open(initialTask, presentation = "popup") {
    const editor = createElement(TaskDetailClient, { initialTask, taskId:"41", presentation, onClose:presentation === "popup" ? close : undefined })
    await act(async () => detailRoot.render(presentation === "popup" ? createElement(TaskDetailDialog, {onClose:close, presentation:"modal", appearance:"task"}, editor) : editor))
  }
  async function select(status = "in_progress") {
    const select = detail.querySelector('select[aria-label="ステータス"]')
    assert.ok(select)
    await act(async () => {
      select.value = status
      select.dispatchEvent(new win.Event("change", { bubbles: true }))
    })
  }
  async function save() {
    const button = detail.querySelector('button[aria-label="ステータスと期限を保存"]')
    assert.ok(button)
    await act(async () => button.click())
  }
  async function change(status = "in_progress") { await select(status); await save() }
  async function dismiss() {
    // Force unmount to also cover navigation outside the dialog controls.
    await act(async () => close())
  }
  return { list, detail, state, open, select, save, change, dismiss, render: async () => act(() => root.render(createElement(component, props))), unmount: async () => act(() => root.unmount()) }
}

test("タスク詳細はガラス装飾のCSSがなくても本体と背面に背景色を持つ", async t => {
  const f = await fixture(t)
  await f.open(f.state.snapshotTask())
  const panel = f.detail.querySelector('[role="dialog"][aria-label="タスク詳細"]')
  assert.ok(panel?.classList.contains("bg-card"))
  const backdrop = f.detail.querySelector('button[aria-hidden="true"]')
  assert.ok(backdrop?.classList.contains("bg-black/45"))
})

test("タスク詳細のポップアップは本文より先にステータスと期限をまとめて操作できる", async t => {
  const f = await fixture(t)
  await f.open(f.state.snapshotTask())
  const group = f.detail.querySelector('[role="group"][aria-label="ステータスと期限"]')
  assert.ok(group)
  const fields = [...group.querySelectorAll("select, input, button")].map(field => field.getAttribute("aria-label"))
  assert.deepEqual(fields, ["ステータス", "期限", "ステータスと期限を保存"])
  assert.equal(f.detail.querySelector("select, textarea"), group.querySelector("select"))
  await f.select()
  assert.equal(group.querySelector("button").disabled, false)
  await f.save()
  assert.match(group.textContent, /ステータスを保存しました/)
})

for (const presentation of ["page", "popup"]) for (const timing of ["before-history", "during-history"]) test(`${presentation}: Task save errors stay visible (${timing})`, async t => {
  const previous = process.env.NEXT_PUBLIC_BOT_REQUESTS_UI_ENABLED
  process.env.NEXT_PUBLIC_BOT_REQUESTS_UI_ENABLED = "true"
  t.after(() => { if (previous === undefined) delete process.env.NEXT_PUBLIC_BOT_REQUESTS_UI_ENABLED; else process.env.NEXT_PUBLIC_BOT_REQUESTS_UI_ENABLED = previous })
  const f = await fixture(t, TodayTasksPage, {}, state => {
    const original = state.api
    state.api = (path, options) => path.startsWith("/api/v1/bot/requests") ? Promise.resolve({ requests: [], truncated: false }) : original(path, options)
    state.failMetadata = true
    if (timing === "during-history") state.pendingMetadata = deferred()
  })
  await f.open(undefined, presentation)
  const purpose = f.detail.querySelector('textarea[aria-label="目的"]')
  await act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value").set.call(purpose, "保存できなかった目的")
    purpose.dispatchEvent(new win.Event("input", { bubbles: true }))
  })
  await act(async () => purpose.dispatchEvent(new win.FocusEvent("focusout", { bubbles: true })))
  const history = [...f.detail.querySelectorAll("button")].find(button => button.textContent === "履歴一覧")
  await act(async () => history.click())
  if (timing === "during-history") await act(async () => f.state.pendingMetadata.resolve())
  const alerts = [...f.detail.querySelectorAll('[role="alert"]')].filter(node => !node.closest("[hidden]"))
  assert.equal(alerts.length, 1)
  assert.equal(alerts[0].textContent, "メタデータの保存失敗")
  assert.equal(Boolean(purpose.closest("[hidden]")), true)
  const request = [...f.detail.querySelectorAll("button")].find(button => button.textContent === "依頼する")
  await act(async () => request.click())
  assert.equal(purpose.value, "保存できなかった目的")
  assert.equal(alerts[0].isConnected, true)
  assert.equal(f.state.metadataWrites.length, 1)
  f.state.failMetadata = false
  f.state.pendingMetadata = null
  await act(async () => purpose.dispatchEvent(new win.FocusEvent("focusout", { bubbles: true })))
  assert.equal(f.detail.querySelectorAll('[role="alert"]').length, 0)
  assert.equal(f.state.metadataWrites.length, 2)
  assert.equal(f.state.snapshotTask().objective, "保存できなかった目的")
})

for (const presentation of ["page", "popup"]) test(`${presentation}: Task history hides the Task form and preserves unsaved values`, async t => {
  const previous = process.env.NEXT_PUBLIC_BOT_REQUESTS_UI_ENABLED
  process.env.NEXT_PUBLIC_BOT_REQUESTS_UI_ENABLED = "true"
  t.after(() => { if (previous === undefined) delete process.env.NEXT_PUBLIC_BOT_REQUESTS_UI_ENABLED; else process.env.NEXT_PUBLIC_BOT_REQUESTS_UI_ENABLED = previous })
  const f = await fixture(t, TodayTasksPage, {}, state => {
    const original = state.api
    state.api = (path, options) => path.startsWith("/api/v1/bot/requests") ? Promise.resolve({ requests: [], truncated: false }) : original(path, options)
  })
  await f.open(undefined, presentation)
  const purpose = f.detail.querySelector('textarea[aria-label="目的"]')
  const budget = f.detail.querySelector('input[aria-label="目安（分）"]')
  assert.ok(purpose)
  assert.ok(budget)
  await act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value").set.call(purpose, "未保存の目的")
    purpose.dispatchEvent(new win.Event("input", { bubbles: true }))
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value").set.call(budget, "23")
    budget.dispatchEvent(new win.Event("input", { bubbles: true }))
  })
  const history = [...f.detail.querySelectorAll("button")].find(button => button.textContent === "履歴一覧")
  assert.ok(history)
  await act(async () => history.click())
  assert.equal(Boolean(purpose.closest("[hidden]")), true)
  assert.equal(Boolean(budget.closest("[hidden]")), true)
  assert.equal(f.detail.querySelector('[aria-label="この項目のBot依頼"]')?.closest("[hidden]"), null)
  const request = [...f.detail.querySelectorAll("button")].find(button => button.textContent === "依頼する")
  await act(async () => request.click())
  assert.equal(Boolean(purpose.closest("[hidden]")), false)
  assert.equal(purpose.value, "未保存の目的")
  assert.equal(budget.value, "23")
  assert.equal(f.state.metadataWrites.length, 0)
})

for (const [label, component, props] of [
  ["今日の作業", TodayTasksPage, {}], ["全作業", WorkListSurface, {}],
  ["Project内のTask", WorkListSurface, { projectId: "12" }],
] as const) {
  test(`${label}: 詳細でReady→進行中を保存して閉じると一覧も更新する`, async t => {
    const f = await fixture(t, component, props)
    assert.match(f.list.textContent, /Ready/)
    await f.open()
    await f.change()
    await f.dismiss()
    assert.equal(f.state.writes, 1)
    assert.doesNotMatch(f.list.textContent, /Ready/)
    assert.match(f.list.textContent, /進行中/)
  })
}

test("タスク一覧の表示切替はフィルターを維持し、プロジェクト内ではタイムラインを追加しない", async t => {
  const f = await fixture(t, WorkListSurface, {}, s => { s.params = new URLSearchParams("status=pending&project_id=12") })
  const link = f.list.querySelector('a[href*="view=timeline"]')
  assert.equal(link?.textContent, "タイムライン")
  assert.equal(link.getAttribute("href"), "/tasks?status=pending&project_id=12&view=timeline")
  f.state.params = new URLSearchParams(link.search)
  await f.render()
  assert.equal(f.list.querySelector('a[aria-current="page"]')?.textContent, "タイムライン")
  assert.ok(f.list.querySelector('a[href="/tasks?status=pending&project_id=12"]'))
  assert.ok(f.list.querySelector('a[href="/tasks?status=pending&project_id=12&view=board"]'))
  const project = await fixture(t, WorkListSurface, { projectId: "12" }, s => s.params.set("view","timeline"))
  assert.equal(project.list.querySelector('[aria-label="タスクのタイムライン"]'), null)
  assert.match(project.list.textContent, /同期確認用Task/)
})

test("タスクタイムラインで作成直後に絞り込んだとき、条件外の新規タスクを残さない", async t => {
  const f = await fixture(t, WorkListSurface, {}, s => {
    s.params = new URLSearchParams("view=timeline&created=41&status_mismatch=41")
  })
  assert.ok(f.list.querySelector("#task-row-41"))
  assert.match(f.list.textContent, /作業を保存しました/)
  const status = f.list.querySelector('option[value="approved"]').closest("select")
  await act(() => {
    status.value = "approved"
    status.dispatchEvent(new win.Event("change", { bubbles: true }))
  })
  assert.equal(f.state.paths.at(-1), "/tasks?view=timeline&status=approved")
  f.state.params = new URL(f.state.paths.at(-1), "https://app.example").searchParams
  f.state.api = async path => {
    assert.equal(path, "/api/v1/tasks?status=approved")
    return { tasks: [] }
  }
  await f.render()
  assert.match(f.list.textContent, /条件に合うタスクはありません/)
  assert.equal(f.list.querySelector("#task-row-41"), null)
})

for (const createdProject of ["13", null]) {
  for (const direct of [true, false]) {
    test(`タスクタイムラインの${direct ? "直リンク" : "一覧からの切替"}で${createdProject ? "別所属" : "未所属"}の作成タスクを集計しない`, async t => {
      const calls = []
      const f = await fixture(t, WorkListSurface, {}, s => {
        s.params = new URLSearchParams("project_id=12&created=42&status_mismatch=42")
        if (direct) s.params.set("view", "timeline")
        const visible = { ...s.snapshotTask(), project_id: "12", scheduled_at: new Date().toISOString() }
        s.api = async path => {
          calls.push(path)
          if (path === "/api/v1/tasks/42") return { task: { ...visible, id: "42", project_id: createdProject, title: "対象外" } }
          return { tasks: [visible] }
        }
      })
      if (!direct) {
        assert.ok(!f.list.querySelector("#task-row-42"))
        const link = f.list.querySelector('a[href*="view=timeline"]')
        assert.equal(link.getAttribute("href"), "/tasks?project_id=12&view=timeline")
        f.state.params = new URLSearchParams(link.search)
        await f.render()
      }
      const chart = f.list.querySelector('[aria-label="タスクのタイムライン"]')
      assert.match(chart.querySelector("h2").textContent, /期間内 1件/)
      assert.deepEqual([...chart.querySelectorAll('a[id^="task-row-"]')].map(a => a.id), ["task-row-41"])
      assert.doesNotMatch(f.list.textContent, /対象外|作業を保存しました/)
      assert.ok(calls.length && calls.every(path => path === "/api/v1/tasks?project_id=12"))
      for (const link of f.list.querySelectorAll("a")) {
        assert.doesNotMatch(link.search, /created=|status_mismatch=/)
      }
      const clear = [...f.list.querySelectorAll("a")].find(a => a.textContent === "クリア")
      assert.equal(clear.getAttribute("href"), "/tasks?view=timeline")
    })
  }
}

for (const filter of ["status=pending", "delegation_type=other"]) {
  test(`タスク一覧の表示時に作成通知より ${filter} を優先する`, async t => {
    const calls = []
    const f = await fixture(t, WorkListSurface, {}, s => {
      s.params = new URLSearchParams(`view=board&${filter}&created=41&status_mismatch=41`)
      s.api = async path => {
        calls.push(path)
        return { tasks: [] }
      }
    })
    assert.deepEqual(calls, [`/api/v1/tasks?${filter}`])
    assert.match(f.list.textContent, /条件に合うタスクはありません/)
    assert.doesNotMatch(f.list.textContent, /作業を保存しました/)
  })
}

test("タスクタイムラインのキャッシュ復元時に移動済みと種別違いの送信待ちを行・件数に含めない", async t => {
  const previous = globalThis.indexedDB
  globalThis.indexedDB = new IDBFactory()
  t.after(() => { globalThis.indexedDB = previous })
  const owner = "fixture-owner"
  const query = "project_id=12&delegation_type=code"
  const path = `/api/v1/tasks?${query}`
  const first = {
    id: "41", title: "確認", project_id: "12", project_name: "準備", status: "pending",
    delegation_type: "code", scheduled_at: new Date().toISOString(),
  }
  const second = { ...first, id: "42", title: "移動した作業" }
  await remember(owner, path, { tasks: [first, second] })
  await remember(owner, "/api/v1/tasks?project_id=13", {
    tasks: [{ ...second, project_id: "13", project_name: "移動先" }],
  })
  await enqueueOutbox(owner, {
    method: "POST", path: "/api/v1/tasks", idempotencyKey: crypto.randomUUID(),
    body: JSON.stringify({ task: {
      title: "別種別の作業", project_id: "12", delegation_type: "other", scheduled_at: first.scheduled_at,
    } }),
  })
  const cached = await readCachedResponse(owner, path)
  assert.ok(cached)
  const f = await fixture(t, WorkListSurface, {}, s => {
    s.params = new URLSearchParams(`view=timeline&${query}`)
    s.api = async url => {
      assert.equal(url, path)
      return cached.data
    }
  })
  const chart = f.list.querySelector('[aria-label="タスクのタイムライン"]')
  assert.match(chart.querySelector("h2").textContent, /期間内 1件/)
  assert.equal(chart.querySelector("h3 span:last-child").textContent, "1件")
  assert.ok(chart.querySelector("#task-row-41"))
  assert.doesNotMatch(chart.textContent, /移動した作業|移動先|別種別の作業|送信待ち/)
})

test("タスクタイムラインで送信待ちの所属先名が未取得でも未所属と表示しない", async t => {
  const f = await fixture(t, WorkListSurface, {}, s => {
    s.params = new URLSearchParams("view=timeline&project_id=12")
    s.patchTask({ id: "pending-new", offline_pending: true, project_id: "12", project_name: null })
  })
  const chart = f.list.querySelector('[aria-label="タスクのタイムライン"]')
  assert.match(chart.textContent, /送信待ち/)
  assert.doesNotMatch(chart.textContent, /プロジェクト未設定/)
})

test("タスクタイムラインは同日の期限を時刻順に表示し、未所属・期間外・未送信を区別する", async t => {
  const today = new Date()
  const at = hour => new Date(today.getFullYear(), today.getMonth(), today.getDate(), hour).toISOString()
  const f = await fixture(t, WorkListSurface, {}, s => {
    s.params = new URLSearchParams("view=timeline&delegation_type=other")
    s.api = async path => {
      assert.equal(path, "/api/v1/tasks?delegation_type=other")
      s.reads++
      const base = s.snapshotTask()
      return { tasks: [
        { ...base, scheduled_at: at(17) },
        { ...base, id: "42", scheduled_at: at(9), project_id: "12", project_name: "準備", status: "approved" },
        { ...base, id: "43", scheduled_at: at(-24 * 28) },
        { ...base, id: "44", scheduled_at: at(24 * 21) },
        { ...base, id: "pending-new", offline_pending: true },
      ] }
    }
  })
  const chart = f.list.querySelector('[aria-label="タスクのタイムライン"]')
  assert.ok(chart?.querySelector('[aria-current="date"]'))
  assert.deepEqual([...chart.querySelectorAll('a[id^="task-row-"]')].map(a => a.id), ["task-row-43","task-row-42","task-row-41","task-row-44"])
  assert.match(chart.querySelector("#task-row-42").textContent, /準備/)
  assert.match(chart.querySelector("#task-row-41").textContent, /プロジェクト未設定/)
  assert.match(chart.querySelector("#task-row-42").textContent, /完了/)
  assert.match(chart.querySelector("#task-row-43").textContent, /期限切れ/)
  assert.equal(chart.querySelector("#task-row-41").getAttribute("href"), "/tasks?view=timeline&delegation_type=other&task=41")
  assert.match(chart.textContent, /送信待ち/)
  assert.equal(chart.querySelector('a[href*="pending-new"]'), null)
  const next = [...chart.querySelectorAll("button")].find(b => b.textContent === "次へ")
  await act(() => next.click())
  assert.equal(chart.querySelector('[aria-current="date"]'), null)
  assert.equal(chart.querySelector("#task-row-44").closest("details"), null)
  assert.equal(f.state.reads, 1)
})

test("タスクタイムラインは未所属のタスクの詳細で期限を保存・解除すると再配置する", async t => {
  const f = await fixture(t, WorkListSurface, {}, s => s.params.set("view", "timeline"))
  assert.match(f.list.textContent, /期限未設定/)
  await f.open()
  await editTaskField(f, 'input[aria-label="期限"]', "2026-11-25T20:00")
  await f.save()
  assert.doesNotMatch(f.list.textContent, /期限未設定/)
  assert.match(f.list.querySelector("#task-row-41").textContent, /20:00/)
  await editTaskField(f, 'input[aria-label="期限"]', "")
  await f.save()
  await f.dismiss()
  assert.match(f.list.textContent, /期限未設定/)
  assert.equal(f.state.metadataWrites.length, 2)
})

test("保存中に詳細がアンマウントされても、保存完了後に一覧を更新する", async t => {
  const f = await fixture(t)
  f.state.pendingWrite = deferred()
  await f.open()
  await f.change()
  await f.dismiss()
  assert.match(f.list.textContent, /Ready/)
  await act(async () => f.state.pendingWrite.resolve())
  assert.doesNotMatch(f.list.textContent, /Ready/)
  assert.match(f.list.textContent, /進行中/)
  assert.equal(f.state.writes, 1)
})

test("保存に失敗したときはReadyを維持し、詳細にエラーを表示する", async t => {
  const f = await fixture(t)
  f.state.failWrite = true
  await f.open()
  await f.change()
  assert.match(f.detail.textContent, /状態を保存できませんでした/)
  assert.match(f.list.textContent, /Ready/)
  await f.dismiss()
  assert.match(f.list.textContent, /Ready/)
})

test("Homeの今日の作業も、詳細で完了したTaskを再取得して除外する", async t => {
  const f = await fixture(t, TodayHome)
  assert.match(f.list.textContent, /同期確認用Task/)
  await f.open()
  await f.change("approved")
  await f.dismiss()
  assert.equal(f.state.writes, 1)
  assert.doesNotMatch(f.list.textContent, /同期確認用Task/)
})

for (const [label, component] of [["今日の作業", TodayTasksPage], ["全作業", WorkListSurface]] as const) {
  test(`${label}: 古い再取得が遅れて完了しても新しい状態を上書きしない`, async t => {
    const f = await fixture(t, component)
    const staleRead = deferred()
    f.state.pendingRead = staleRead
    await act(async () => transitionTask("41", "in_progress"))
    await act(async () => transitionTask("41", "pending"))
    assert.match(f.list.textContent, /Ready/)
    await act(async () => staleRead.resolve())
    assert.match(f.list.textContent, /Ready/)
    assert.doesNotMatch(f.list.textContent, /進行中/)
  })
}

test("一覧を離れた後は変更通知で再取得しない", async t => {
  const f = await fixture(t)
  await f.unmount()
  const reads = f.state.reads
  await act(async () => transitionTask("41", "in_progress"))
  assert.equal(f.state.reads, reads)
})

async function paginatedFixture(t, count = 52) {
  let tasks = []
  const options = [
    { id: "20", key: "ready", name: "Ready", category: "todo", color: "gray", position: 0, canonical_status: "pending" },
    { id: "21", key: "progress", name: "進行中", category: "in_progress", color: "blue", position: 1, canonical_status: "in_progress" },
  ]
  const f = await fixture(t, WorkListSurface, { projectId: "12" }, state => {
    tasks = Array.from({ length: count }, (_, i) => ({ ...state.snapshotTask(), id: String(i + 1), title: `ページTask ${i + 1}`, project_id: "12", status_option: options[0] }))
    state.confirm = true
    state.projectCalls = []
    state.projectTasks = async (id, filters) => {
      state.projectCalls.push({ id, ...filters })
      const start = Number(filters.cursor ?? 0)
      return { tasks: structuredClone(tasks.slice(start, start + 50)), status_options: options, next_cursor: start + 50 < tasks.length ? String(start + 50) : null }
    }
    state.api = async (path, init = {}) => {
      state.writes++
      if (state.failWrite) throw Error("状態を保存できませんでした")
      const id = path.match(/tasks\/(\d+)/)[1]
      if (init.method === "DELETE") { tasks = tasks.filter(task => task.id !== id); return }
      const input = JSON.parse(init.body)
      tasks = tasks.map(task => task.id === id ? { ...task, status: input.status, status_option: options.find(o => o.id === input.status_option_id) } : task)
      return { task: structuredClone(tasks.find(task => task.id === id)) }
    }
  })
  async function more() {
    const button = [...f.list.querySelectorAll("button")].find(b => b.textContent === "さらに読み込む")
    assert.ok(button)
    await act(async () => button.click())
  }
  async function rowAction(id, label) {
    const row = f.list.querySelector(`#task-row-${id}`)
    assert.ok(row)
    await act(async () => row.querySelector('button[aria-haspopup="menu"]').click())
    const action = [...row.querySelectorAll('[role="menuitem"]')].find(b => b.textContent === label)
    assert.ok(action)
    await act(async () => action.click())
  }
  return { ...f, more, rowAction }
}

test("Projectの追加読み込み後に後半の行を変更しても、読み込み済みの全行が残る", async t => {
  const f = await paginatedFixture(t)
  await f.more()
  assert.equal(f.list.querySelectorAll("article").length, 52)
  await f.rowAction("52", "進行中")
  assert.equal(f.list.querySelectorAll("article").length, 52)
  assert.match(f.list.querySelector("#task-row-52").textContent, /進行中/)
  assert.deepEqual(f.state.projectCalls.map(c => c.cursor), [undefined, "50", undefined, "50"])
})

test("Projectの後半の行を削除しても、ほかの読み込み済みの行は残る", async t => {
  const f = await paginatedFixture(t)
  await f.more()
  await f.rowAction("52", "削除")
  assert.equal(f.list.querySelectorAll("article").length, 51)
  assert.ok(f.list.querySelector("#task-row-51"))
  assert.equal(f.list.querySelector("#task-row-52"), null)
})

test("行の変更失敗後に再取得が成功しても、エラーと読み込み済みの行を保持する", async t => {
  const f = await paginatedFixture(t)
  await f.more()
  f.state.failWrite = true
  await f.rowAction("52", "進行中")
  assert.match(f.list.textContent, /状態を保存できませんでした/)
  assert.equal(f.list.querySelectorAll("article").length, 52)
  assert.match(f.list.querySelector("#task-row-52").textContent, /Ready/)
  // A later successful refresh must not erase the operation error either.
  await act(async () => window.dispatchEvent(new win.Event("renote-tasks-changed")))
  assert.match(f.list.textContent, /状態を保存できませんでした/)
  f.state.failWrite = false
  await f.rowAction("52", "進行中")
  assert.doesNotMatch(f.list.textContent, /状態を保存できませんでした/)
  assert.match(f.list.querySelector("#task-row-52").textContent, /進行中/)
})

test("フィルターを切り替えたらページ数を引き継がず先頭から取得する", async t => {
  const f = await paginatedFixture(t, 152)
  await f.more()
  await f.more()
  assert.equal(f.list.querySelectorAll("article").length, 150)
  await f.rowAction("150", "進行中")
  assert.equal(f.list.querySelectorAll("article").length, 150)
  assert.equal(f.list.querySelector("#task-row-151"), null)
  f.state.params = new URLSearchParams("delegation_type=other")
  await f.render()
  assert.equal(f.list.querySelectorAll("article").length, 50)
  assert.equal(f.state.projectCalls.at(-1).delegation_type, "other")
})

test("Homeの再描画とカレンダー開閉は初回の全体取得を繰り返さない", async t => {
  const f = await fixture(t, TodayHome)
  const readCounts = () => [f.state.reads, f.state.calendarReads, f.state.documentReads, f.state.googleConnectionReads, f.state.googleEventReads]
  const initialReads = readCounts()
  assert.ok(initialReads[0] >= 1)
  assert.deepEqual(initialReads.slice(1), [1, 1, 1, 1])
  const toggle = f.list.querySelector('button[aria-controls="today-home-calendar"]')
  assert.ok(toggle)
  for (let i = 0; i < 2; i++) {
    const expanded = toggle.getAttribute("aria-expanded")
    await act(async () => toggle.click())
    assert.notEqual(toggle.getAttribute("aria-expanded"), expanded)
    assert.deepEqual(readCounts(), initialReads)
    await f.render()
    assert.deepEqual(readCounts(), initialReads)
    assert.match(f.list.textContent, /同期確認用Task/)
  }
})

test("Homeの完了操作はTaskだけ再取得し、Calendar・Document・Googleを再取得しない", async t => {
  const f = await fixture(t, TodayHome)
  assert.equal(f.state.googleEventReads, 1)
  const reads = [f.state.calendarReads, f.state.documentReads, f.state.googleConnectionReads, f.state.googleEventReads]
  const button = f.list.querySelector('button[aria-label="同期確認用Task を完了する"]')
  assert.ok(button)
  await act(async () => button.click())
  assert.doesNotMatch(f.list.textContent, /同期確認用Task/)
  assert.deepEqual([f.state.calendarReads, f.state.documentReads, f.state.googleConnectionReads, f.state.googleEventReads], reads)
})

test("Home初回の古い取得が遅れて返っても、通知後の完了状態を上書きしない", async t => {
  const initialRead = deferred()
  const f = await fixture(t, TodayHome, {}, state => { state.pendingRead = initialRead })
  await act(async () => transitionTask("41", "approved"))
  await act(async () => initialRead.resolve())
  assert.doesNotMatch(f.list.textContent, /同期確認用Task/)
})

test("HomeのTask再取得失敗は表示し、次の再取得成功で解消する", async t => {
  const f = await fixture(t, TodayHome)
  f.state.failRead = true
  await act(async () => transitionTask("41", "in_progress"))
  assert.match(f.list.textContent, /作業を読み込めませんでした/)
  assert.equal(f.state.calendarReads, 1)
  f.state.failRead = false
  await act(async () => transitionTask("41", "pending"))
  assert.doesNotMatch(f.list.textContent, /作業を読み込めませんでした/)
})

async function calendarFixture(t) {
  const f = await fixture(t, TodayHome, {}, state => {
    state.calendarData.events = [{ id: "fixture-event", calendar_list_id: "fixture-list", title: "合成予定", description: "", source: "calendar", can_edit: true, start_at: "2026-10-28T01:00:00Z", end_at: "2026-10-28T02:00:00Z", participants: [] }]
  })
  async function saveCalendar() {
    const edit = [...f.list.querySelectorAll("button")].find(b => b.textContent === "合成予定を編集")
    assert.ok(edit)
    await act(async () => edit.click())
    const save = [...f.list.querySelectorAll("button")].find(b => b.textContent === "合成予定を保存")
    assert.ok(save)
    await act(async () => save.click())
  }
  return { ...f, saveCalendar }
}

test("予定保存後の全体再取得でTaskを反映したら、古いTask再取得エラーも消す", async t => {
  const f = await calendarFixture(t)
  f.state.failRead = true
  await act(async () => transitionTask("41", "approved"))
  assert.match(f.list.textContent, /作業を読み込めませんでした/)
  f.state.failRead = false
  await f.saveCalendar()
  assert.equal(f.state.calendarWrites, 1)
  assert.equal(f.state.calendarReads, 2)
  assert.doesNotMatch(f.list.textContent, /同期確認用Task/)
  assert.doesNotMatch(f.list.textContent, /作業を読み込めませんでした/)
})

test("古い全体再取得がTaskを反映しないときは、新しいTask再取得エラーを消さない", async t => {
  const f = await calendarFixture(t)
  const oldRead = deferred()
  f.state.pendingRead = oldRead
  await f.saveCalendar()
  f.state.failRead = true
  await act(async () => transitionTask("41", "in_progress"))
  assert.match(f.list.textContent, /作業を読み込めませんでした/)
  await act(async () => oldRead.resolve())
  assert.match(f.list.textContent, /作業を読み込めませんでした/)
})

function boardLanes(list) {
  return Object.fromEntries([...list.querySelectorAll("section")].map(lane => [
    lane.querySelector("h2").textContent.split("·")[0].trim(),
    [...lane.querySelectorAll("article")].map(card => card.textContent),
  ]))
}

test("Projectボード: 詳細でReady→進行中を保存して閉じるとカードのステータスも更新する", async t => {
  const f = await fixture(t, ProjectBoardClient, { projectId: "12" })
  assert.match(boardLanes(f.list)["進行中"].join(), /Ready/)
  await f.open()
  await f.change()
  await f.dismiss()
  assert.equal(f.state.writes, 1)
  const lanes = boardLanes(f.list)
  assert.equal(lanes["進行中"].length, 1)
  assert.doesNotMatch(lanes["進行中"][0], /Ready/)
  assert.match(lanes["進行中"][0], /進行中/)
})

test("Projectボード: 詳細で完了にして閉じるとカードが保管済みレーンへ移る", async t => {
  const f = await fixture(t, ProjectBoardClient, { projectId: "12" })
  await f.open()
  await f.change("approved")
  await f.dismiss()
  const lanes = boardLanes(f.list)
  assert.deepEqual(lanes["進行中"], [])
  assert.equal(lanes["保管済み"].length, 1)
  assert.match(lanes["保管済み"][0], /同期確認用Task/)
})

test("Projectボード: 再取得中も読み込み表示に戻さず、古い再取得の結果で上書きしない", async t => {
  const f = await fixture(t, ProjectBoardClient, { projectId: "12" })
  const staleRead = deferred()
  const before = f.state.reads
  f.state.pendingRead = staleRead
  await act(async () => transitionTask("41", "approved"))
  assert.equal(boardLanes(f.list)["進行中"].length, 1)
  await act(async () => transitionTask("41", "pending"))
  assert.match(boardLanes(f.list)["進行中"].join(), /Ready/)
  await act(async () => staleRead.resolve())
  assert.ok(f.state.reads >= before + 2)
  const lanes = boardLanes(f.list)
  assert.match(lanes["進行中"].join(), /Ready/)
  assert.deepEqual(lanes["保管済み"], [])
})

test("Projectボード: Task変更後の再取得に失敗してもボードを残してエラーを表示する", async t => {
  const f = await fixture(t, ProjectBoardClient, { projectId: "12" })
  f.state.failRead = true
  await act(async () => transitionTask("41", "in_progress"))
  assert.match(f.list.textContent, /プロジェクトを読み込めませんでした/)
  assert.equal(boardLanes(f.list)["進行中"].length, 1)
  f.state.failRead = false
  await act(async () => transitionTask("41", "pending"))
  assert.doesNotMatch(f.list.textContent, /プロジェクトを読み込めませんでした/)
})

test("Project概要: 詳細で完了にして閉じると進み具合を再取得する", async t => {
  const f = await fixture(t, ProjectOverviewClient, { projectId: "12" })
  const before = f.state.reads
  await f.open()
  await f.change("approved")
  await f.dismiss()
  assert.ok(f.state.reads > before)
  assert.match(f.list.textContent, /完了/)
  assert.doesNotMatch(f.list.textContent, /概要を読み込み中/)
})

test("Documentの残っているTask: 詳細でReady→進行中にして閉じると残件から外れる", async t => {
  const f = await fixture(t, DocumentRemainingTasksPanel, { projectId: "12" })
  assert.match(f.list.textContent, /同期確認用Task/)
  await f.open()
  await f.change()
  await f.dismiss()
  assert.doesNotMatch(f.list.textContent, /同期確認用Task/)
})

async function dragCard(f, laneName) {
  const card = f.list.querySelector("#task-row-41")
  const lane = [...f.list.querySelectorAll("section")].find(item => item.querySelector("h2").textContent.startsWith(laneName))
  assert.ok(card && lane)
  await act(async () => { card.dispatchEvent(new win.Event("dragstart", { bubbles: true })) })
  await act(async () => { lane.dispatchEvent(new win.Event("drop", { bubbles: true, cancelable: true })) })
}

test("Projectボード: Task変更後の再取得が遅れて届いても、その後に保存したボード移動を巻き戻さない", async t => {
  const f = await fixture(t, ProjectBoardClient, { projectId: "12" })
  const staleRead = deferred(), save = deferred()
  f.state.pendingRead = staleRead
  await act(async () => transitionTask("41", "in_progress"))
  f.state.pendingBoardWrite = save
  await dragCard(f, "保管済み")
  assert.equal(boardLanes(f.list)["保管済み"].length, 1)
  await act(async () => staleRead.resolve())
  assert.equal(boardLanes(f.list)["保管済み"].length, 1, "保存前に始まった再取得で巻き戻さない")
  await act(async () => save.resolve())
  assert.equal(f.state.boardWrites, 1)
  assert.equal(f.state.snapshotTask().status, "approved")
  const lanes = boardLanes(f.list)
  assert.deepEqual(lanes["進行中"], [])
  assert.equal(lanes["保管済み"].length, 1)
})

test("Projectボード: 保存中に始まった再取得も、保存後の状態で上書きされる", async t => {
  const f = await fixture(t, ProjectBoardClient, { projectId: "12" })
  const save = deferred()
  f.state.pendingBoardWrite = save
  await dragCard(f, "保管済み")
  await act(async () => transitionTask("41", "approved").catch(() => {}))
  await act(async () => save.resolve())
  const lanes = boardLanes(f.list)
  assert.deepEqual(lanes["進行中"], [])
  assert.equal(lanes["保管済み"].length, 1)
})

test("Projectボード: 初回取得中にTask変更があり再取得も失敗したら、読み込み中のままにせずエラー画面にする", async t => {
  const first = deferred()
  const f = await fixture(t, ProjectBoardClient, { projectId: "12" }, state => { state.pendingRead = first })
  f.state.failRead = true
  await act(async () => transitionTask("41", "in_progress"))
  await act(async () => first.resolve())
  assert.match(f.list.textContent, /プロジェクトを読み込めませんでした/)
  assert.equal(f.list.querySelectorAll("#task-row-41").length, 0)
})

test("Project概要: 初回取得中にTask変更があり再取得も失敗したら、読み込み中のままにせずエラー画面にする", async t => {
  const first = deferred()
  const f = await fixture(t, ProjectOverviewClient, { projectId: "12" }, state => { state.pendingProject = first })
  f.state.failProject = true
  await act(async () => transitionTask("41", "in_progress"))
  await act(async () => first.resolve())
  assert.doesNotMatch(f.list.textContent, /概要を読み込み中/)
  assert.match(f.list.textContent, /プロジェクトを読み込めませんでした/)
})

test("Project概要: 表示済みの概要の再取得に失敗したら、概要を残して更新失敗を知らせ、次の成功で消す", async t => {
  const f = await fixture(t, ProjectOverviewClient, { projectId: "12" })
  assert.ok(f.list.querySelector("h1, h2"))
  const shown = f.list.textContent
  f.state.failProject = true
  await act(async () => transitionTask("41", "approved"))
  const alert = f.list.querySelector('[role="alert"]')
  assert.ok(alert)
  assert.match(alert.textContent, /プロジェクトを読み込めませんでした/)
  assert.ok(f.list.textContent.includes(shown.slice(0, 20)))
  f.state.failProject = false
  await act(async () => transitionTask("41", "pending"))
  assert.equal(f.list.querySelector('[role="alert"]'), null)
})

test("Projectボード: Project固有のステータス選択肢で変更して閉じると、カードに選択肢名が出る", async t => {
  const options = [
    { id: "101", key: "todo", name: "未着手", category: "todo", color: "gray", position: 0, canonical_status: "pending" },
    { id: "102", key: "doing", name: "作業中", category: "in_progress", color: "blue", position: 1, canonical_status: "in_progress" },
    { id: "103", key: "done", name: "納品済み", category: "complete", color: "green", position: 2, canonical_status: "approved" },
  ]
  const f = await fixture(t, ProjectBoardClient, { projectId: "12" }, state => {
    state.statusOptions = options
    state.patchTask({ project_id: "12", project_name: "同期確認Project", status_option: options[0] })
  })
  assert.match(boardLanes(f.list)["進行中"].join(), /未着手/)
  await f.open()
  await f.change("102")
  await f.dismiss()
  assert.equal(f.state.snapshotTask().status_option?.id, "102")
  assert.match(boardLanes(f.list)["進行中"].join(), /作業中/)
  await f.open()
  await f.change("103")
  await f.dismiss()
  const lanes = boardLanes(f.list)
  assert.deepEqual(lanes["進行中"], [])
  assert.match(lanes["保管済み"].join(), /納品済み/)
})


test("ステータス編集: 選択だけでは送信せず、保存で一覧とバッジに反映する", async t => {
  const f = await fixture(t)
  await f.open()
  await f.select()
  assert.equal(f.state.writes, 0)
  assert.match(f.detail.textContent, /未保存の変更があります/)
  assert.match(f.list.textContent, /Ready/)
  await f.save()
  assert.equal(f.state.writes, 1)
  assert.match(f.detail.textContent, /ステータスを保存しました/)
  assert.match(f.list.textContent, /進行中/)
})

test("ステータス編集: 保存失敗でも選択を保持し、保存で再試行できる", async t => {
  const f = await fixture(t)
  f.state.failWrite = true
  await f.open(); await f.select(); await f.save()
  assert.equal(f.detail.querySelector('select[aria-label="ステータス"]').value, "in_progress")
  assert.match(f.detail.textContent, /状態を保存できませんでした/)
  assert.doesNotMatch(f.detail.textContent, /ステータスを保存しました/)
  f.state.failWrite = false
  await f.save()
  assert.equal(f.state.writes, 2)
  assert.match(f.detail.textContent, /ステータスを保存しました/)
})

test("ステータス編集: 未保存の×・Escape・背景クリックは破棄確認を通す", async t => {
  const f = await fixture(t)
  await f.open(); await f.select()
  await act(async () => f.detail.querySelector('button[aria-label="閉じる"]').click())
  assert.equal(f.state.confirmCalls, 1)
  assert.ok(f.detail.querySelector('[role="dialog"]'))
  await act(async () => document.dispatchEvent(new win.KeyboardEvent("keydown", {key:"Escape",bubbles:true,cancelable:true})))
  assert.equal(f.state.confirmCalls, 2)
  assert.ok(f.detail.querySelector('[role="dialog"]'))
  f.state.confirm = true
  await act(async () => f.detail.querySelector('button[aria-hidden]').click())
  assert.ok(!f.detail.querySelector('[role="dialog"]'))
  assert.equal(f.state.confirmCalls, 3)
  assert.equal(f.state.writes, 0)
})

test("ステータス編集: 保存中は連打と×・Escape・背景による閉鎖を止める", async t => {
  const f = await fixture(t)
  f.state.pendingWrite = deferred()
  await f.open(); await f.select(); await f.save()
  await act(async () => {
    f.detail.querySelector('button[aria-label="ステータスと期限を保存"]').click()
    f.detail.querySelector('button[aria-label="閉じる"]').click()
    f.detail.querySelector('button[aria-hidden]').click()
    document.dispatchEvent(new win.KeyboardEvent("keydown", {key:"Escape",bubbles:true,cancelable:true}))
  })
  assert.equal(f.state.writes, 1)
  assert.ok(f.detail.querySelector('[role="dialog"]'))
  assert.match(f.detail.textContent, /保存中/)
  await act(async () => f.state.pendingWrite.resolve())
  await act(async () => f.detail.querySelector('button[aria-label="閉じる"]').click())
  assert.ok(!f.detail.querySelector('[role="dialog"]'))
})

test("ステータス編集: 200応答でも要求と状態が違えば保存成功を表示しない", async t => {
  const f = await fixture(t)
  f.state.mismatchStatus = true
  await f.open(); await f.select(); await f.save()
  assert.match(f.detail.textContent, /保存後のステータスを確認できませんでした/)
  assert.doesNotMatch(f.detail.textContent, /ステータスを保存しました/)
  assert.equal(f.detail.querySelector('select[aria-label="ステータス"]').value, "in_progress")
})


test("ステータス編集: 保存前に元の状態へ選び直すと保存も破棄確認も不要", async t => {
  const f = await fixture(t)
  await f.open(); await f.select(); await f.select("pending")
  assert.equal(f.detail.querySelector('button[aria-label="ステータスと期限を保存"]').disabled, true)
  await act(async () => f.detail.querySelector('button[aria-label="閉じる"]').click())
  assert.ok(!f.detail.querySelector('[role="dialog"]'))
  assert.equal(f.state.confirmCalls, 0)
  assert.equal(f.state.writes, 0)
})

test("ステータス編集: Project選択肢のIDが応答と違うと成功扱いにしない", async t => {
  const options = [
    { id:"101", name:"未着手", canonical_status:"pending", category:"todo", color:"gray" },
    { id:"102", name:"作業中", canonical_status:"in_progress", category:"in_progress", color:"blue" },
  ]
  const f = await fixture(t, TodayTasksPage, {}, state => {
    state.statusOptions = options; state.mismatchOption = true
    state.patchTask({project_id:"12", status_option:options[0]})
  })
  await f.open(); await f.select("102"); await f.save()
  assert.match(f.detail.textContent, /保存後のステータスを確認できませんでした/)
  assert.doesNotMatch(f.detail.textContent, /ステータスを保存しました/)
})

test("ステータス編集: 初期Task読取りの古い応答で保存済み状態を上書きしない", async t => {
  const f = await fixture(t)
  const read = deferred()
  f.state.pendingDetailRead = read
  await f.open(f.state.snapshotTask())
  await f.select(); await f.save()
  await act(async () => read.resolve())
  assert.equal(f.detail.querySelector('select[aria-label="ステータス"]').value, "in_progress")
  assert.match(f.detail.textContent, /ステータスを保存しました/)
})

test("Taskプロパティ: 作成APIも端末日時をUTCにして送り、再取得時のずれを防ぐ", async t => {
  const f = await fixture(t)
  await createTask({ title: "期限付きTask", source_memo_text: "", delegation_type: "other", time_budget_minutes: 30, scheduled_at: "2026-11-25T20:00", project_id: "12" })
  assert.equal(f.state.creates[0].scheduled_at, new Date("2026-11-25T20:00").toISOString())
  assert.ok(f.state.creates[0].scheduled_at.endsWith("Z"))
})

test("Taskプロパティ: 同じoption IDでも実statusが違うならPickerで変更できる", async t => {
  const option = { id: "101", name: "Ready", canonical_status: "pending", category: "todo", color: "gray" }
  let selected = null
  const f = await fixture(t, TaskStatusPicker, { task: { id: "41", status: "in_progress", status_option: option }, options: [option], onChange: async value => { selected = value } })
  await act(async () => f.list.querySelector("button").click())
  assert.equal(f.list.querySelector('button[role="option"]').getAttribute("aria-selected"), "false")
  await act(async () => f.list.querySelector('button[role="option"]').click())
  assert.equal(selected?.id, "101")
})


async function editTaskField(f, selector, value) {
  const input = f.detail.querySelector(selector)
  assert.ok(Boolean(input), `editable field ${selector}`)
  await act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value").set.call(input, value)
    input.dispatchEvent(new win.Event("input", { bubbles: true }))
  })
  return input
}
async function saveTaskField(f, label) {
  const button = f.detail.querySelector(`button[aria-label="${label}"]`)
  assert.ok(Boolean(button), `save button ${label}`)
  await act(async () => button.click())
}

test("Taskプロパティ: ステータス本体と古い選択肢が違っても、実際の状態から変更して保存できる", async t => {
  const options = [{ id: "101", name: "古い未着手名", canonical_status: "pending", category: "todo", color: "gray" }, { id: "102", name: "現在の進行中", canonical_status: "in_progress", category: "in_progress", color: "blue" }]
  const f = await fixture(t, TodayTasksPage, {}, state => { state.statusOptions = options; state.patchTask({ project_id: "12", status: "in_progress", status_option: options[0] }) })
  await f.open()
  assert.equal(f.detail.querySelector('select[aria-label="ステータス"]').value, "102")
  assert.match(f.list.textContent, /進行中/)
  assert.doesNotMatch(f.list.textContent, /古い未着手名/)
  await f.select("101"); await f.save()
  assert.equal(f.state.writes, 1)
  assert.equal(f.state.snapshotTask().status, "pending")
  assert.match(f.detail.textContent, /ステータスを保存しました/)
})

test("ステータスと期限を1回で保存し、失敗しても両方の入力を保持する", async t => {
  const f = await fixture(t)
  await f.open()
  assert.equal(f.detail.querySelectorAll('button[aria-label="ステータスと期限を保存"]').length, 1)
  assert.equal(f.detail.querySelector('button[aria-label="ステータスを保存"],button[aria-label="期限を保存"]'), null)
  const date = "2026-11-25T20:00"
  await f.select()
  await editTaskField(f, 'input[aria-label="期限"]', date)
  f.state.failWrite = true
  await f.save()
  assert.equal(f.detail.querySelector('select[aria-label="ステータス"]').value, "in_progress")
  assert.equal(f.detail.querySelector('input[aria-label="期限"]').value, date)
  assert.match(f.detail.textContent, /状態を保存できませんでした/)
  f.state.failWrite = false
  await f.save()
  assert.equal(f.state.writes, 2)
  assert.equal(f.state.metadataWrites.length, 0)
  assert.equal(f.state.snapshotTask().scheduled_at, new Date(date).toISOString())
  assert.equal(f.state.snapshotTask().status, "in_progress")
  assert.match(f.detail.textContent, /ステータスと期限を保存しました/)
  await f.select("pending")
  await editTaskField(f, 'input[aria-label="期限"]', "")
  await f.save()
  assert.equal(f.state.snapshotTask().scheduled_at, null)
  assert.equal(f.state.snapshotTask().status, "pending")
  assert.equal(f.state.writes, 3)
  assert.equal(f.state.metadataWrites.length, 0)
})

test("旧APIが期限を無視したとき、入力を残し再保存で期限だけを送る", async t => {
  const f = await fixture(t)
  f.state.ignoreTransitionDeadline = true
  await f.open()
  await f.select()
  const date = "2026-11-25T20:00"
  const input = await editTaskField(f, 'input[aria-label="期限"]', date)
  await f.save()
  assert.equal(f.state.snapshotTask().status, "in_progress")
  assert.equal(f.state.snapshotTask().scheduled_at, null)
  assert.equal(input.value, date)
  assert.match(f.detail.textContent, /ステータスは保存されました。期限/)
  assert.doesNotMatch(f.detail.textContent, /ステータスと期限を保存しました/)
  assert.equal(f.state.metadataWrites.length, 0)
  await f.save()
  assert.equal(f.state.writes, 1)
  assert.deepEqual(f.state.metadataWrites, [{ scheduled_at: new Date(date).toISOString() }])
  assert.match(f.detail.textContent, /期限を保存しました/)
  assert.equal(input.getAttribute("aria-invalid"), "false")
})

test("Taskプロパティ: 期限は明示保存でUTCを送信し、JSTの入力と再表示がずれない", async t => {
  const previousTz = process.env.TZ
  process.env.TZ = "Asia/Tokyo"
  t.after(() => { if (previousTz === undefined) delete process.env.TZ; else process.env.TZ = previousTz })
  const f = await fixture(t)
  await f.open()
  const input = await editTaskField(f, 'input[aria-label="期限"]', "2026-11-25T20:00")
  await act(async () => input.dispatchEvent(new win.FocusEvent("focusout", { bubbles: true })))
  assert.equal(f.state.metadataWrites.length, 0, "native date picker blur must not save intermediate values")
  await saveTaskField(f, "ステータスと期限を保存")
  assert.equal(f.state.metadataWrites[0].scheduled_at, "2026-11-25T11:00:00.000Z")
  assert.equal(f.detail.querySelector('input[aria-label="期限"]').value, "2026-11-25T20:00")
  assert.match(f.detail.textContent, /期限を保存しました/)
  await editTaskField(f, 'input[aria-label="期限"]', "")
  await saveTaskField(f, "ステータスと期限を保存")
  assert.equal(f.state.snapshotTask().scheduled_at, null)
})

test("Taskプロパティ: 目安を編集・保存でき、失敗時は値を保持して再試行する", async t => {
  const f = await fixture(t)
  await f.open()
  await editTaskField(f, 'input[aria-label="目安（分）"]', "45")
  f.state.failMetadata = true
  await saveTaskField(f, "目安を保存")
  assert.equal(f.detail.querySelector('input[aria-label="目安（分）"]').value, "45")
  assert.match(f.detail.textContent, /メタデータの保存失敗/)
  f.state.failMetadata = false
  await saveTaskField(f, "目安を保存")
  assert.equal(f.state.snapshotTask().time_budget_minutes, 45)
  assert.match(f.detail.textContent, /目安を保存しました/)
  await editTaskField(f, 'input[aria-label="目安（分）"]', "0")
  await saveTaskField(f, "目安を保存")
  assert.equal(f.state.metadataWrites.length, 2)
  assert.match(f.detail.textContent, /1以上の整数/)
})

test("Taskプロパティ: 保存前の遅いTask取得で期限と目安の入力を上書きしない", async t => {
  const f = await fixture(t), read = deferred()
  f.state.pendingDetailRead = read
  await f.open(f.state.snapshotTask())
  await editTaskField(f, 'input[aria-label="期限"]', "2026-11-25T20:00")
  await editTaskField(f, 'input[aria-label="目安（分）"]', "45")
  await act(async () => read.resolve())
  assert.equal(f.detail.querySelector('input[aria-label="期限"]').value, "2026-11-25T20:00")
  assert.equal(f.detail.querySelector('input[aria-label="目安（分）"]').value, "45")
})

test("Taskプロパティ: 期限の保存中は二重送信と閉鎖を止め、完了後にステータスも保存できる", async t => {
  const f = await fixture(t)
  await f.open()
  await editTaskField(f, 'input[aria-label="期限"]', "2026-11-25T20:00")
  f.state.pendingMetadata = deferred()
  await saveTaskField(f, "ステータスと期限を保存")
  await act(async () => { f.detail.querySelector('button[aria-label="ステータスと期限を保存"]').click(); f.detail.querySelector('button[aria-label="閉じる"]').click() })
  assert.equal(f.state.metadataWrites.length, 1)
  assert.ok(Boolean(f.detail.querySelector('[role="dialog"]')))
  await act(async () => f.state.pendingMetadata.resolve())
  await f.select(); await f.save()
  assert.equal(f.state.snapshotTask().status, "in_progress")
})

for (const projectId of ["12", null]) test(`Task list hides removed Document counts and menu entries (project=${projectId !== null})`, async t => {
  const related = [{ id: "91", title: "保存済みの関連資料" }]
  let task
  const f = await fixture(t, () => createElement(TaskListItem, { task, editHref: "/tasks/41/edit?return_to=%2Ftasks" }), {}, state => {
    state.patchTask({ project_id: projectId, related_documents: related })
    task = state.snapshotTask()
  })
  assert.doesNotMatch(f.list.textContent, /(?:Document|ドキュメント)\s+1/)
  const menus = [...f.list.querySelectorAll('button[aria-label="同期確認用Taskのメニュー"]')]
  assert.ok(menus.length > 0)
  for (const button of menus) {
    await act(async () => button.click())
    const menu = f.list.querySelector('[role="menu"]')
    assert.ok(menu)
    assert.doesNotMatch(menu.textContent, /(?:Document|ドキュメント)\s+1/)
    assert.equal(menu.querySelector('a[href^="/documents"]'), null)
    assert.ok(menu.querySelector('a[href="/tasks/41/edit?return_to=%2Ftasks"]'))
    assert.equal(Boolean(menu.querySelector('a[href="/projects/12"]')), projectId !== null)
    await act(async () => button.click())
  }
  assert.deepEqual(f.state.snapshotTask().related_documents, related)
  assert.equal(f.state.metadataWrites.length, 0)
})

for (const projectId of ["12", null]) for (const presentation of ["page", "popup"]) {
  test(`Task does not repeat related Documents (project=${projectId !== null}, ${presentation})`, async t => {
    const related = [{ id: "91", title: "保存済みの関連資料" }]
    const f = await fixture(t, TodayTasksPage, {}, state => state.patchTask({ project_id: projectId, related_documents: related }))
    await f.open(undefined, presentation)
    assert.doesNotMatch(f.detail.textContent, /関連(?:Document|ドキュメント)|既存を紐づけ|紐づけを解除/)
    assert.equal(Boolean(f.detail.querySelector('a[href="/documents/91"]')), false)
    assert.equal(f.state.documentCreates, 0)
    assert.equal(f.state.documentReads, 0)
    assert.equal(f.state.metadataWrites.length, 0)
    assert.deepEqual(f.state.snapshotTask().related_documents, related)
  })
}

for (const [label, href] of [["編集", "/tasks/41/edit"], ["Project", "/projects/12"]]) {
  test(`minor: ${label}リンクも未保存の破棄確認を通す`, async t => {
    const f = await fixture(t, TodayTasksPage, {}, state => state.patchTask({project_id:"12",project_name:"同期Project",related_documents:[{id:"91",title:"関連Doc"}]}))
    await f.open(); await f.select()
    const link = f.detail.querySelector(`a[href="${href}"]`)
    assert.ok(link)
    await act(async () => link.click())
    assert.equal(f.state.confirmCalls, 1)
    assert.ok(f.detail.querySelector('[role="dialog"]'))
    assert.deepEqual(f.state.paths, [])
    f.state.confirm = true
    await act(async () => link.click())
    assert.ok(!f.detail.querySelector('[role="dialog"]'))
    assert.deepEqual(f.state.paths, [href])
    assert.equal(f.state.writes, 0)
  })
}

test("minor: 保存中は編集への移動でも閉じない", async t => {
  const f = await fixture(t, TodayTasksPage, {}, state => state.patchTask({project_id:"12",related_documents:[{id:"91",title:"関連Doc"}]}))
  f.state.pendingWrite = deferred()
  await f.open(); await f.select(); await f.save()
  await act(async () => f.detail.querySelector('a[href="/tasks/41/edit"]').click())
  assert.ok(f.detail.querySelector('[role="dialog"]'))
  assert.deepEqual(f.state.paths, [])
  assert.equal(f.state.documentCreates, 0)
  await act(async () => f.state.pendingWrite.resolve())
  assert.match(f.detail.textContent, /ステータスを保存しました/)
})

for (const changed of [true, false]) {
  test(`minor: 他の更新でstatusが${changed?"変わればdraftを破棄":"同じならdraftを維持"}する`, async t => {
    const f = await fixture(t, TodayTasksPage, {}, state => {
      state.patchTask({project_id:"12",project_name:"同期Project"})
    })
    await f.open(); await f.select()
    f.state.patchTask(changed ? {status:"approved",status_option:null} : {})
    await editTaskField(f, 'input[aria-label="目安（分）"]', "25")
    await saveTaskField(f, "目安を保存")
    assert.equal(f.detail.querySelector('select[aria-label="ステータス"]').value, changed?"approved":"in_progress")
    assert.equal(f.detail.querySelector('button[aria-label="ステータスと期限を保存"]').disabled, changed)
    if (changed) assert.doesNotMatch(f.detail.textContent, /未保存の変更があります/)
    else {await f.save();assert.equal(f.state.writes,1)}
  })
}


test("minor: page表示の編集リンクも未保存確認を通す", async t => {
  const f = await fixture(t)
  await f.open(undefined, "page"); await f.select()
  await act(async () => f.detail.querySelector('a[href="/tasks/41/edit"]').click())
  assert.equal(f.state.confirmCalls, 1)
  assert.deepEqual(f.state.paths, [])
  f.state.confirm = true
  await act(async () => f.detail.querySelector('a[href="/tasks/41/edit"]').click())
  assert.deepEqual(f.state.paths, ["/tasks/41/edit"])
})

test("minor: 修飾キーで編集リンクを別タブに開いても現在のdraftを閉じない", async t => {
  const f = await fixture(t)
  await f.open(); await f.select()
  const link = f.detail.querySelector('a[href="/tasks/41/edit"]')
  // Prevent only happy-dom's native navigation; the editor must leave modified clicks untouched.
  let reachedAnchor = false
  link.addEventListener("click", event => { reachedAnchor = true; event.preventDefault() }, {once:true})
  await act(async () => link.dispatchEvent(new win.MouseEvent("click",{bubbles:true,cancelable:true,ctrlKey:true})))
  assert.equal(reachedAnchor, true)
  assert.ok(f.detail.querySelector('[role="dialog"]'))
  assert.equal(f.state.confirmCalls, 0)
  assert.deepEqual(f.state.paths, [])
  assert.equal(f.detail.querySelector('select[aria-label="ステータス"]').value,"in_progress")
})

for (const [label, component] of [
  ["mobile Task list", ProjectInboxClient],
  ["overview", ProjectOverviewClient],
  ["desktop board", ProjectBoardClient],
] as const) {
  test(`${label}: returning with created re-reads the retained list and ignores a pre-create response`, async t => {
    win.happyDOM.setWindowSize({ width: label === "mobile Task list" ? 375 : 1280, height: 812 })
    t.after(async () => { await act(async () => win.happyDOM.setWindowSize({ width: 1024, height: 768 })) })
    let storedTasks = []
    let gate = null
    let reads = 0
    let projectReads = 0
    const f = await fixture(t, component, { projectId: "12" }, state => {
      const readProject = state.project
      state.project = async (...args) => { projectReads++; return readProject(...args) }
      storedTasks = [{ ...state.snapshotTask(), project_id: "12" }]
      async function read() {
        reads++
        const snapshot = structuredClone(storedTasks)
        if (gate) await gate.promise
        return snapshot
      }
      state.projectTasks = async () => ({ project: { id: "12" }, tasks: await read(), next_cursor: null })
      state.projectInbox = async () => ({ project: { id: "12", name: "同期確認Project", outcome: "", status_options: [] }, sections: [
        { key: "needs_judgment", label: "要判断", tasks: [] },
        { key: "in_motion", label: "進行中", tasks: await read() },
        { key: "archived", label: "保管済み", tasks: [] },
      ] })
    })
    assert.match(f.list.textContent, /同期確認用Task/)
    const oldRead = deferred()
    gate = oldRead
    // A retained page can have an earlier read in flight while the create sheet saves.
    await act(async () => window.dispatchEvent(new win.Event("renote-tasks-changed")))
    const beforeReturn = reads
    gate = null
    storedTasks = [{ ...f.state.snapshotTask(), id: "42", title: "追加直後に表示するTask", project_id: "12" }, ...storedTasks]
    f.state.params = new URLSearchParams("created=42")
    await f.render()
    assert.ok(reads > beforeReturn, "created must re-read without a second mutation event or browser reload")
    assert.match(f.list.textContent, /追加直後に表示するTask/)
    await act(async () => oldRead.resolve())
    assert.match(f.list.textContent, /追加直後に表示するTask/, "late pre-create reads cannot overwrite the new list")
    const afterReturn = reads
    f.state.params = new URLSearchParams("created=42&task=42")
    await f.render()
    assert.equal(reads, afterReturn, "opening Task detail does not refetch the whole collection")
    const metadataAfterReturn = projectReads
    f.state.params = new URLSearchParams()
    await f.render()
    assert.equal(reads, afterReturn, "dismissing the creation notice must not re-read Tasks")
    assert.equal(projectReads, metadataAfterReturn, "dismissing the notice must not re-read Project metadata")
    storedTasks = [{ ...f.state.snapshotTask(), id: "43", title: "次の作成で再取得するTask", project_id: "12" }, ...storedTasks]
    f.state.params = new URLSearchParams("created=43")
    await f.render()
    assert.ok(reads > afterReturn, "a later creation must still re-read after notice dismissal")
    assert.match(f.list.textContent, /次の作成で再取得するTask/)
  })
}

test("mobile Task list: shows a just-created Task even when the first collection response misses it", async t => {
  win.happyDOM.setWindowSize({ width: 375, height: 812 })
  t.after(async () => { await act(async () => win.happyDOM.setWindowSize({ width: 1024, height: 768 })) })
  let created = null, detailReads = 0
  const f = await fixture(t, ProjectInboxClient, { projectId: "12" }, state => {
    state.projectTasks = async () => ({ project: { id: "12" }, tasks: Array.from({ length: 25 }, (_, i) => ({ ...state.snapshotTask(), id: String(i + 1), title: `既存タスク${i + 1}` })), next_cursor: null })
    const api = state.api
    state.api = async (path, options = {}) => {
      if (path === "/api/v1/tasks/42") { detailReads++; return { task: created } }
      const result = await api(path, options)
      if (path === "/api/v1/tasks" && options.method === "POST") created = result.task
      return result
    }
  })
  await act(async () => { await createTask({ title: "今追加したタスク", source_memo_text: "", delegation_type: "other", time_budget_minutes: 30, project_id: "12" }) })
  // The collection still returns its pre-create snapshot; the write response is committed.
  f.state.params = new URLSearchParams("created=42")
  await f.render()
  assert.match(f.list.textContent, /今追加したタスク/)
  assert.ok(Boolean(f.list.querySelector('a[href="/tasks/42"]')))
  assert.match(f.list.textContent, /作業を保存しました/)
  assert.equal(detailReads, 1)
  f.state.params = new URLSearchParams()
  await f.render()
  assert.equal(detailReads, 1, "closing the notice must not re-fetch the created Task")
})

test("mobile Task list: creation returns to all Tasks and resets a retained completed filter", async t => {
  win.happyDOM.setWindowSize({ width: 375, height: 812 })
  t.after(async () => { await act(async () => win.happyDOM.setWindowSize({ width: 1024, height: 768 })) })
  const f = await fixture(t, ProjectInboxClient, { projectId: "12" })
  const completed = f.list.querySelector('button[aria-label="完了 0件"]')
  assert.ok(completed)
  await act(async () => completed.click())
  assert.doesNotMatch(f.list.textContent, /同期確認用Task/)
  f.state.params = new URLSearchParams("created=41")
  await f.render()
  assert.match(f.list.textContent, /同期確認用Task/)
  assert.equal(f.list.querySelector('button[aria-label="すべて 1件"]').getAttribute("aria-pressed"), "true")
})


test("mobile Task list: dismissing the real notice preserves filters and expanded rows; the next creation resets them", async t => {
  win.happyDOM.setWindowSize({ width: 375, height: 812 })
  t.after(async () => { await act(async () => win.happyDOM.setWindowSize({ width: 1024, height: 768 })) })
  let tasks = [], reads = 0
  const f = await fixture(t, ProjectInboxClient, { projectId: "12" }, state => {
    state.params = new URLSearchParams("created=1")
    tasks = Array.from({ length: 25 }, (_, index) => ({ ...state.snapshotTask(), id: String(index + 1), project_id: "12", title: `保持するTask ${index + 1}` }))
    state.projectTasks = async () => { reads++; return { project: { id: "12" }, tasks: structuredClone(tasks), next_cursor: null } }
    state.router.replace = path => { win.history.replaceState({}, "", path); state.params = new URL(path, win.location.href).searchParams }
  })
  win.history.replaceState({}, "", "/projects/12?created=1")
  await act(async () => f.list.querySelector('button[aria-label="進行中 25件"]').click())
  await act(async () => [...f.list.querySelectorAll("button")].find(button => button.textContent === "さらに表示する").click())
  assert.ok(Boolean(f.list.querySelector('a[href="/tasks/25"]')))
  const beforeDismiss = reads
  await act(async () => f.list.querySelector('button[aria-label="通知を閉じる"]').click())
  await f.render()
  assert.equal(f.state.params.has("created"), false)
  assert.equal(reads, beforeDismiss)
  assert.equal(f.list.querySelector('button[aria-label="進行中 25件"]').getAttribute("aria-pressed"), "true")
  assert.ok(Boolean(f.list.querySelector('a[href="/tasks/25"]')))
  assert.doesNotMatch(f.list.textContent, /作業を保存しました|読み込み中/)
  tasks.unshift({ ...f.state.snapshotTask(), id: "26", project_id: "12", title: "次に作成したTask" })
  f.state.params = new URLSearchParams("created=26")
  await f.render()
  assert.equal(f.list.querySelector('button[aria-label="すべて 26件"]').getAttribute("aria-pressed"), "true")
  assert.ok(Boolean(f.list.querySelector('a[href="/tasks/26"]')))
  assert.equal(Boolean(f.list.querySelector('a[href="/tasks/25"]')), false)
  assert.ok(reads > beforeDismiss)
})

for (const { field, value, save, otherField, otherValue, otherSave } of [
  { field: "期限", value: "2026-11-25T20:00", save: "ステータスと期限を保存", otherField: "目安（分）", otherValue: "45", otherSave: "目安を保存" },
  { field: "目安（分）", value: "45", save: "目安を保存", otherField: "期限", otherValue: "2026-11-25T20:00", otherSave: "ステータスと期限を保存" },
]) test(`Taskプロパティ: ${field}の保存失敗を入力直下に関連付け、別項目の保存でも消さない`, async t => {
  const f = await fixture(t)
  await f.open()
  const input = await editTaskField(f, `input[aria-label="${field}"]`, value)
  const section = input.closest("section")
  f.state.failMetadata = true
  await saveTaskField(f, save)
  const alert = section.querySelector('[role="alert"]')
  assert.ok(Boolean(alert), "the failed field must contain its own error")
  assert.match(alert.textContent, /メタデータの保存失敗/)
  assert.equal(input.getAttribute("aria-invalid"), "true")
  assert.equal(input.getAttribute("aria-describedby"), alert.id)
  f.state.failMetadata = false
  await editTaskField(f, `input[aria-label="${otherField}"]`, otherValue)
  await saveTaskField(f, otherSave)
  assert.equal(input.value, value)
  assert.ok(Boolean(section.querySelector('[role="alert"]')), "saving another field must not clear this failure")
  await saveTaskField(f, save)
  assert.equal(Boolean(section.querySelector('[role="alert"]')), false)
  assert.equal(input.getAttribute("aria-invalid"), "false")
  assert.equal(input.hasAttribute("aria-describedby"), false)
})

test("Taskプロパティ: 目安の不正値は項目内に出し、入力の修正で解消する", async t => {
  const f = await fixture(t)
  await f.open()
  const input = await editTaskField(f, 'input[aria-label="目安（分）"]', "0")
  await saveTaskField(f, "目安を保存")
  assert.equal(f.state.metadataWrites.length, 0)
  assert.match(input.closest("section").querySelector('[role="alert"]')?.textContent ?? "", /1以上の整数/)
  assert.equal(input.getAttribute("aria-invalid"), "true")
  await editTaskField(f, 'input[aria-label="目安（分）"]', "45")
  assert.equal(Boolean(input.closest("section").querySelector('[role="alert"]')), false)
  assert.equal(input.getAttribute("aria-invalid"), "false")
})


for (const mismatch of ["id", "project_id", "unavailable"]) test(`mobile creation fallback preserves the list when the created Task is ${mismatch}`, async t => {
  win.happyDOM.setWindowSize({ width: 375, height: 812 })
  t.after(async () => { await act(async () => win.happyDOM.setWindowSize({ width: 1024, height: 768 })) })
  let available = false, detailReads = 0
  const f = await fixture(t, ProjectInboxClient, { projectId: "12" }, state => {
    state.params = new URLSearchParams("created=42")
    const api = state.api
    state.api = async (path, options) => {
      if (path !== "/api/v1/tasks/42") return api(path, options)
      detailReads++
      if (!available && mismatch === "unavailable") throw Error("Task read failed")
      return { task: { ...state.snapshotTask(), id: !available && mismatch === "id" ? "43" : "42", title: "補完するタスク", project_id: !available && mismatch === "project_id" ? "99" : "12" } }
    }
  })
  assert.match(f.list.textContent, /同期確認用Task/)
  assert.doesNotMatch(f.list.textContent, /補完するタスク/)
  assert.match(f.list.textContent, /追加したタスクをまだ一覧に表示できません/)
  available = true
  const retry = [...f.list.querySelectorAll("button")].find(button => button.textContent === "もう一度試す")
  assert.ok(retry)
  await act(async () => retry.click())
  assert.match(f.list.textContent, /補完するタスク/)
  assert.equal(detailReads, 2)
})


test("mobile creation fallback discards a late response for the previous creation", async t => {
  win.happyDOM.setWindowSize({ width: 375, height: 812 })
  t.after(async () => { await act(async () => win.happyDOM.setWindowSize({ width: 1024, height: 768 })) })
  const old = deferred()
  const f = await fixture(t, ProjectInboxClient, { projectId: "12" }, state => {
    const api = state.api
    state.api = async (path, options) => {
      if (path === "/api/v1/tasks/42") { await old.promise; return { task: { ...state.snapshotTask(), id: "42", project_id: "12", title: "古い取得" } } }
      if (path === "/api/v1/tasks/43") return { task: { ...state.snapshotTask(), id: "43", project_id: "12", title: "新しい取得" } }
      return api(path, options)
    }
  })
  f.state.params = new URLSearchParams("created=42")
  await f.render()
  f.state.params = new URLSearchParams("created=43")
  await f.render()
  assert.match(f.list.textContent, /新しい取得/)
  await act(async () => old.resolve())
  assert.match(f.list.textContent, /新しい取得/)
  assert.doesNotMatch(f.list.textContent, /古い取得/)
})


test("mobile creation ignores malformed IDs instead of turning them into API paths", async t => {
  win.happyDOM.setWindowSize({ width: 375, height: 812 })
  t.after(async () => { await act(async () => win.happyDOM.setWindowSize({ width: 1024, height: 768 })) })
  let reads = 0
  const f = await fixture(t, ProjectInboxClient, { projectId: "12" }, state => {
    state.params = new URLSearchParams({ created: "../other" })
    const api = state.api
    state.api = async (...args) => { reads++; return api(...args) }
  })
  assert.match(f.list.textContent, /同期確認用Task/)
  assert.equal(reads, 0)
})

test("ボードのクイック追加は選択した完了状態で作成し、保管済みに表示する", async t => {
  const f = await fixture(t, ProjectBoardClient, { projectId: "12" }, state => {
    const inbox = state.projectInbox
    state.projectInbox = async () => {
      const result = await inbox()
      if (state.creates.length) result.sections[2].tasks.push({ ...state.snapshotTask(), ...state.creates[0], id: "42" })
      return result
    }
  })
  const select = f.list.querySelector('select[name="status"]')
  assert.ok(select)
  const form = select.closest("form")
  const input = form.querySelector("textarea")
  await act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value").set.call(input, "提出済み")
    input.dispatchEvent(new win.Event("input", { bubbles: true }))
    select.value = "approved"
    select.dispatchEvent(new win.Event("change", { bubbles: true }))
  })
  const refresh = deferred()
  f.state.pendingRead = refresh
  await act(async () => form.querySelector('button[type="submit"]').click())
  assert.equal(f.state.creates.length, 1)
  assert.equal(f.state.creates[0].status, "approved")
  assert.equal(select.value, "pending")
  assert.match(boardLanes(f.list)["保管済み"].join(), /提出済み/)
  assert.doesNotMatch(boardLanes(f.list)["進行中"].join(), /提出済み/)
  await act(async () => refresh.resolve())
  assert.equal(boardLanes(f.list)["保管済み"].length, 1)
})

test("ボードでステータスが反映されなくても作成済みカードの詳細を案内し、再送しない", async t => {
  const f = await fixture(t, ProjectBoardClient, { projectId: "12" }, state => {
    state.createdTaskOverride = { status: "pending", status_option: null }
  })
  const select = f.list.querySelector('select[name="status"]')
  const form = select.closest("form")
  const input = form.querySelector("textarea")
  await act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value").set.call(input, "提出済み")
    input.dispatchEvent(new win.Event("input", { bubbles: true }))
    select.value = "approved"
    select.dispatchEvent(new win.Event("change", { bubbles: true }))
  })
  await act(async () => form.querySelector('button[type="submit"]').click())
  assert.equal(f.state.creates.length, 1)
  assert.equal(f.state.writes, 0)
  assert.equal(input.value, "")
  const warning = form.querySelector('[role="alert"]')
  assert.match(warning?.textContent ?? "", /選択したステータス/)
  assert.equal(warning.querySelector("a").getAttribute("href"), "/tasks/42")
})

async function taskEditor(t, returnTo?: string) {
  const { list, state } = await fixture(t, EditTaskClient, { taskId: "41" }, state => {
    state.patchTask({ objective: "目的を詳細に表示", scheduled_at: "2026-10-28T08:15:00Z" })
    if (returnTo) state.params.set("return_to", returnTo)
    state.router.replace = path => state.paths.push(path)
  })
  const link = list.querySelector("a")
  assert.ok(link)
  const description = list.querySelector("textarea")
  async function edit(value: string) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value").set.call(description, value)
      description.dispatchEvent(new win.Event("input", { bubbles: true }))
    })
  }
  return { list, state, link, description, edit, back: () => act(async () => link.click()) }
}

test("タスク編集で変更がなければポップアップを開かずタスク詳細に戻る", async t => {
  const f = await taskEditor(t, "https://example.org/tasks")
  assert.equal(f.link.dataset.taskPopup, "false")
  await f.back()
  assert.deepEqual(f.state.paths, ["/tasks/41"])
  assert.equal(f.state.confirmCalls, 0)
})

test("タスク編集の破棄をキャンセルすると入力を保持し、破棄すると保存せず元のボードに戻る", async t => {
  const board = "/projects/12?view=board&status=pending"
  const f = await taskEditor(t, board)
  await f.edit("変更した詳細")
  await f.back()
  assert.equal(f.state.confirmCalls, 1)
  assert.deepEqual(f.state.paths, [])
  assert.equal(f.description.value, "変更した詳細")
  f.state.confirm = true
  await f.back()
  assert.deepEqual(f.state.paths, [board])
  assert.equal(f.state.metadataWrites.length, 0)
})

test("詳細を元の値に戻すと破棄確認なしで絞り込み済みのタスク一覧に戻る", async t => {
  const f = await taskEditor(t, "/tasks?view=list")
  await f.edit("書き換え")
  await f.edit("目的を詳細に表示")
  await f.back()
  assert.equal(f.state.confirmCalls, 0)
  assert.deepEqual(f.state.paths, ["/tasks?view=list"])
})

test("タスク編集で再取得が遅れても入力を保持し、同じ項目の上書きは確認後だけ行う", async t => {
  const pending = deferred()
  const initialTask = { id: "41", title: "元のタイトル", delegation_type: "other", time_budget_minutes: 15 }
  const { list, state } = await fixture(t, EditTaskClient, { taskId: "41", initialTask }, state => {
    state.pendingDetailRead = pending
  })
  const title = list.querySelector('input[type="text"]')
  await act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value").set.call(title, "編集中")
    title.dispatchEvent(new win.Event("input", { bubbles: true }))
  })
  const submit = () => act(async () => list.querySelector("form").requestSubmit())
  await submit()
  assert.deepEqual(state.metadataWrites, [])
  await act(async () => pending.resolve())
  assert.equal(title.value, "編集中")
  await act(async () => list.querySelector("a").click())
  assert.equal(state.confirmCalls, 1)
  assert.deepEqual(state.paths, [])
  await submit()
  assert.equal(state.confirmCalls, 2)
  assert.deepEqual(state.metadataWrites, [])
  assert.equal(title.value, "編集中")
  state.confirm = true
  await submit()
  assert.deepEqual(state.metadataWrites, [{ title: "編集中" }])
  assert.deepEqual(state.paths, ["/tasks/41"])
})

test("タスク編集で未編集の項目は再取得した値を反映し、変更した項目だけ送信する", async t => {
  const pending = deferred()
  const initialTask = { id: "41", title: "元のタイトル", delegation_type: "other", time_budget_minutes: 15 }
  const { list, state } = await fixture(t, EditTaskClient, { taskId: "41", initialTask }, state => {
    state.pendingDetailRead = pending
    state.patchTask({ scheduled_at: "2026-12-24T12:30:59Z" })
  })
  const description = list.querySelector("textarea")
  await act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value").set.call(description, "新しい詳細")
    description.dispatchEvent(new win.Event("input", { bubbles: true }))
  })
  await act(async () => pending.resolve())
  assert.equal(list.querySelector('input[type="text"]').value, state.snapshotTask().title)
  assert.equal(description.value, "新しい詳細")
  await act(async () => list.querySelector("form").requestSubmit())
  assert.equal(state.confirmCalls, 0)
  assert.deepEqual(state.metadataWrites, [{ description: "新しい詳細" }])
})

test("タスク編集の未保存時だけサイドバー移動とタブを閉じる操作を確認する", async t => {
  const f = await taskEditor(t)
  const sidebar = document.createElement("a")
  sidebar.href = "/projects"
  document.body.append(sidebar)
  let clicks = 0
  sidebar.addEventListener("click", event => { clicks++; event.preventDefault() })
  let prompts = 0
  win.confirm = () => { prompts++; return false }
  t.after(() => { sidebar.remove(); delete win.confirm })
  const unload = () => win.dispatchEvent(new win.Event("beforeunload", { cancelable: true }))
  assert.equal(unload(), true)
  await f.edit("未保存")
  sidebar.click()
  assert.equal(prompts, 1)
  assert.equal(clicks, 0)
  assert.equal(unload(), false)
  sidebar.dispatchEvent(new win.MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true }))
  assert.equal(prompts, 1)
  await f.edit("目的を詳細に表示")
  assert.equal(unload(), true)
  sidebar.click()
  assert.equal(clicks, 2)
  assert.equal(prompts, 1)
})

test("タスク編集でブラウザーの戻るをキャンセルするとルーターを止め、破棄すると移動する", async t => {
  win.history.replaceState({}, "", "/tasks/41/edit")
  const f = await taskEditor(t)
  const forward = t.mock.method(win.history, "forward", () => {})
  let moved = 0
  const onMove = () => { moved++ }
  win.addEventListener("popstate", onMove)
  win.confirm = () => false
  t.after(() => {
    win.removeEventListener("popstate", onMove)
    win.history.replaceState({}, "", "/tasks")
    delete win.confirm
  })
  await f.edit("未保存")
  const traverse = path => {
    win.history.replaceState({}, "", path)
    win.dispatchEvent(new win.Event("popstate"))
  }
  traverse("/tasks")
  assert.equal(moved, 0)
  assert.equal(forward.mock.callCount(), 1)
  traverse("/tasks/41/edit")
  assert.equal(f.description.value, "未保存")
  win.confirm = () => true
  traverse("/tasks")
  assert.equal(moved, 1)
  assert.deepEqual(f.state.metadataWrites, [])
})

test("タスク編集の保存中は戻れず、保存成功時は破棄を確認しない", async t => {
  const f = await taskEditor(t)
  await f.edit("保存する詳細")
  f.state.pendingMetadata = deferred()
  await act(async () => f.list.querySelector("form").requestSubmit())
  await f.back()
  assert.deepEqual(f.state.paths, [])
  await act(async () => f.state.pendingMetadata.resolve())
  assert.deepEqual(f.state.paths, ["/tasks/41"])
  assert.equal(f.state.confirmCalls, 0)
  assert.equal(f.state.metadataWrites[0].description, "保存する詳細")
})

test("タスク編集で再取得に失敗したら入力を残して保存を止め、再試行後に競合を確認する", async t => {
  const initialTask = { id: "41", title: "元のタイトル", delegation_type: "other", time_budget_minutes: 15 }
  const { list, state } = await fixture(t, EditTaskClient, { taskId: "41", initialTask }, state => {
    state.failDetailRead = true
    state.patchTask({ description: "別の端末の変更" })
  })
  const description = list.querySelector("textarea")
  await act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value").set.call(description, "下書き")
    description.dispatchEvent(new win.Event("input", { bubbles: true }))
  })
  const submit = () => act(async () => list.querySelector("form").requestSubmit())
  await submit()
  assert.deepEqual(state.metadataWrites, [])
  state.failDetailRead = false
  await act(async () => list.querySelector('button[type="button"]').click())
  assert.equal(description.value, "下書き")
  await submit()
  assert.equal(state.confirmCalls, 1)
  assert.deepEqual(state.metadataWrites, [])
})
