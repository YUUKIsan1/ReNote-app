import assert from "node:assert/strict"
import { after, test } from "node:test"
import { createRequire } from "node:module"
import { mkdtempSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { fileURLToPath } from "node:url"

const frontend = fileURLToPath(new URL("../../../", import.meta.url))
const req = createRequire(join(frontend, "package.json"))
const { build, stop } = req("esbuild")
const { Window } = req("happy-dom")
const dir = mkdtempSync(join(tmpdir(), "renote-create-save-"))
const mocks = {
  "@heroui/react/drawer": `import React from 'react';const wrap=tag=>({children,...props})=>React.createElement(tag,props,children);export const Drawer=Object.assign(({children,onOpenChange})=>{globalThis.__createSave.closeDrawer=()=>onOpenChange(false);return React.createElement('div',null,children)},{Backdrop:({children,...props})=>{globalThis.__createSave.backdrop=props;return children},Content:wrap('div'),Dialog:wrap('section'),Header:wrap('header'),Heading:wrap('h2'),Body:wrap('div'),Footer:wrap('footer'),Handle:()=>null});`,
  "next/link": `import React from 'react';export default function Link({children,...props}){return React.createElement('a',props,children)}`,
  "next/navigation": `export const useRouter=()=>globalThis.__createSave.router;export const usePathname=()=>window.location.pathname;export const useSearchParams=()=>new URLSearchParams(globalThis.__createSave.search);`,
  "@/lib/api/projects": `export const fetchProjects=()=>globalThis.__createSave.list();export const fetchProject=(id,owner)=>globalThis.__createSave.detail(id,owner);`,
  "@/components/projects/ProjectShell": `import React from 'react';export const ProjectShell=({children,projectName})=>React.createElement('section',null,projectName,children);`,
  "@/lib/api/tasks": `export const createTask=(input,owner)=>globalThis.__createSave.create(input,owner);`,
}
await build({
  absWorkingDir: frontend, outfile: join(dir, "fixture.cjs"), platform: "node", format: "cjs", bundle: true, logLevel: "silent",
  stdin: { contents: `export{act,createElement}from'react';export{createRoot}from'react-dom/client';export{GuestGateProvider}from'./src/lib/auth/guest-gate';export{NewTaskClient}from'./src/components/tasks/NewTaskClient';export{ProjectNewTaskClient}from'./src/components/projects/ProjectNewTaskClient';export{TaskCreateDock}from'./src/components/tasks/TaskCreateDock';export{TaskCreatedNotice}from'./src/components/tasks/TaskCreatedNotice';export{QueuedOfflineError}from'./src/lib/pwa/outbox';export{readTaskDraftSnapshot}from'./src/lib/tasks/create-draft';`, resolveDir: frontend, loader: "tsx" },
  plugins: [{ name: "create-save-boundaries", setup(b) {
    b.onResolve({ filter: /^(?:react|react-dom)(?:\/.*)?$/ }, a => ({ path: req.resolve(a.path), external: true }))
    b.onResolve({ filter: /.*/ }, a => Object.hasOwn(mocks, a.path) ? { path: a.path, namespace: "mock" } : undefined)
    b.onLoad({ filter: /.*/, namespace: "mock" }, a => ({ contents: mocks[a.path], loader: "js", resolveDir: frontend }))
  } }],
})
const win = new Window({ url: "https://app.example/projects/12/new" })
for (const name of ["document", "navigator", "HTMLElement", "HTMLInputElement", "Element", "Node", "Event", "MouseEvent", "sessionStorage"])
  Object.defineProperty(globalThis, name, { configurable: true, value: win[name] })
Object.defineProperty(globalThis, "window", { configurable: true, value: win })
globalThis.getComputedStyle = win.getComputedStyle.bind(win)
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const { act, createElement, createRoot, GuestGateProvider, NewTaskClient, ProjectNewTaskClient, TaskCreateDock, TaskCreatedNotice, QueuedOfflineError, readTaskDraftSnapshot } = req(join(dir, "fixture.cjs"))
after(() => { stop(); win.happyDOM.close(); rmSync(dir, { recursive: true, force: true }) })

async function fixture(t, component = NewTaskClient, props = { fixedProjectId: "12", initialStatusLabel: "着手前" }, setup = () => {}) {
  win.sessionStorage.clear()
  win.localStorage.removeItem("renote.task.create-draft.epoch")
  const state = {
    owner: "first", projectOwners: [], taskOwners: [],
    writes: 0, fail: false, offline: false, pending: null, paths: [], replacements: [], inputs: [], scrolls: [], listReads: 0, detailReads: 0, projectList: [{id: "12"}], listPending: null, detailError: null, detailPending: null,
    router: { push(path) { state.paths.push(path) }, replace(path) { state.replacements.push(path) } },
    list: async () => { state.listReads++; return state.listPending ? await state.listPending : state.projectList },
    detail: async (id, owner) => {
      state.projectOwners.push(owner)
      state.detailReads++
      if (state.detailPending) await state.detailPending
      if (state.detailError) throw state.detailError
      return { id, name: "作業するProject", outcome: "", can_manage_invite: false, status_options: [] }
    },
    create: async (input, owner) => {
      state.taskOwners.push(owner)
      state.writes++; state.inputs.push(input)
      if (state.pending) await state.pending
      if (state.offline) throw new QueuedOfflineError()
      if (state.fail instanceof Error) throw state.fail
      if (state.fail) throw state.fail === "empty" ? undefined : Error("作業を保存できませんでした")
      return { id: "91", project_id: "12", status: "pending", status_option: null, ...state.created }
    },
  }
  setup(state)
  globalThis.__createSave = state
  const originalScroll = win.HTMLElement.prototype.scrollIntoView
  win.HTMLElement.prototype.scrollIntoView = function(options) { state.scrolls.push({ element: this, options }) }
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await act(() => root.unmount()); container.remove(); win.HTMLElement.prototype.scrollIntoView = originalScroll })
  async function renderOwner(owner) {
    const child = component === NewTaskClient ? createElement(component, { ...props, owner }) : createElement(component, props)
    await act(async () => {
      root.render(createElement(GuestGateProvider, { isGuest: owner === null, sessionUserId: owner }, child))
    })
    await act(async () => { await new Promise(resolve => win.requestAnimationFrame(resolve)) })
  }
  await renderOwner(state.owner)
  async function typeInput(name, value) {
    await act(async () => {
      const input = container.querySelector(`input[name="${name}"]`)
      Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value").set.call(input, value)
      input.dispatchEvent(new win.Event("input", { bubbles: true }))
    })
  }
  const leave = () => act(async () => { root.render(null) })
  const showDock = () => act(async () => { root.render(createElement(TaskCreateDock, { owner: state.owner })) })
  return { container, state, typeInput, title: value => typeInput("title", value), renderOwner, leave, showDock, buttons: () => [...container.querySelectorAll('button[type="submit"]')],
    submit: () => container.querySelector("form").dispatchEvent(new win.Event("submit", { bubbles: true, cancelable: true })) }
}

test("認証確定まで復元せず、同じプロジェクトでもアカウント変更時に入力を引き継がない", async t => {
  const key = "renote.task.create-draft"
  const f = await fixture(t, ProjectNewTaskClient, { projectId: "12" }, state => {
    state.owner = undefined
    win.sessionStorage.setItem(key, JSON.stringify({ ownerId: "first", projectId: "12", title: "作業", sourceMemoText: "メモ" }))
  })
  assert.ok(!f.container.querySelector("form"))
  assert.equal(f.state.detailReads, 0)
  await f.renderOwner("first")
  assert.equal(f.container.querySelector('input[name="title"]').value, "作業")
  assert.equal(f.container.querySelector('textarea[name="source_memo"]').value, "メモ")
  await f.renderOwner("second")
  assert.equal(f.container.querySelector('input[name="title"]').value, "")
  assert.equal(f.container.querySelector('textarea[name="source_memo"]').value, "")
  assert.deepEqual(f.state.projectOwners, ["first", "second"])
  await f.title("別の作業")
  assert.equal(JSON.parse(win.sessionStorage.getItem(key)).ownerId, "second")
  await act(async () => f.submit())
  assert.deepEqual(f.state.taskOwners, ["second"])
  assert.equal(f.state.inputs[0].title, "別の作業")
  assert.equal(win.sessionStorage.getItem(key), null)
  await f.renderOwner(null)
  assert.ok(!f.container.querySelector("form"))
})

for (const offline of [false, true]) {
  test(`送信中に画面を離れても${offline ? "オフライン待機" : "保存成功"}で送信分だけ消去する`, async t => {
    const f = await fixture(t, ProjectNewTaskClient, { projectId: "12" })
    await f.title("作業")
    let finish
    f.state.pending = new Promise(resolve => { finish = resolve })
    f.state.offline = offline
    await act(async () => f.submit())
    await f.leave()
    await act(async () => finish())
    assert.deepEqual(f.state.paths, [])
    assert.equal(win.sessionStorage.getItem("renote.task.create-draft"), null)
  })

  test(`切替前の${offline ? "オフライン待機" : "保存成功"}で現在の下書きを消去・遷移しない`, async t => {
    const f = await fixture(t, ProjectNewTaskClient, { projectId: "12" })
    await f.title("前の作業")
    let finish
    f.state.pending = new Promise(resolve => { finish = resolve })
    f.state.offline = offline
    await act(async () => f.submit())
    assert.deepEqual(f.state.taskOwners, ["first"])
    await f.renderOwner("second")
    if (offline) {
      // AppShell drops the first owner's draft on a switch. Entering the
      // same text on return must create a new draft, not resume the old one.
      win.sessionStorage.removeItem("renote.task.create-draft")
      await f.renderOwner("first")
      assert.equal(f.container.querySelector('input[name="title"]').value, "")
    }
    const title = offline ? "前の作業" : "新しい作業"
    await f.title(title)
    await act(async () => finish())
    assert.deepEqual(f.state.paths, [])
    assert.equal(JSON.parse(win.sessionStorage.getItem("renote.task.create-draft")).title, title)
  })
}

const draftKey = "renote.task.create-draft"

async function leaveDuringSave(t, initialDraft = {}) {
  const pending = Promise.withResolvers()
  const f = await fixture(t, ProjectNewTaskClient, { projectId: "12" }, state => {
    state.pending = pending.promise
    win.history.replaceState(null, "", "/projects/12")
    win.history.pushState(null, "", "/projects/12/new")
    win.sessionStorage.setItem(draftKey, JSON.stringify({
      ownerId: state.owner, projectId: "12", sourceMemoText: "説明", checklist: ["確認"], ...initialDraft,
    }))
  })
  await f.title("送信中の作業")
  await act(async () => f.submit())
  assert.equal(f.state.writes, 1)
  const revision = JSON.parse(win.sessionStorage.getItem(draftKey)).revision
  assert.ok(revision)
  win.history.back()
  assert.equal(win.location.pathname, "/projects/12")
  await f.showDock()
  const input = name => f.container.querySelector(`[name="${name}"]`)?.value
  const finish = async () => {
    await act(async () => { pending.resolve() })
    await act(async () => { await new Promise(resolve => win.requestAnimationFrame(resolve)) })
    assert.deepEqual(f.state.paths, [])
    assert.deepEqual(f.state.replacements, [])
  }
  return { f, input, finish, revision }
}

async function reopenTask(f, via) {
  if (via === "続けて追加") {
    const resume = f.container.querySelector(".task-create-dock button")
    assert.match(resume.textContent, /続けて追加/)
    await act(async () => resume.click())
    assert.deepEqual(f.state.paths, ["/projects/12/new?view=inbox"])
    win.history.pushState(null, "", f.state.paths.pop())
  } else {
    win.history.forward()
  }
  assert.equal(win.location.pathname, "/projects/12/new")
  await f.renderOwner(f.state.owner)
}

async function resumePendingTask(t, via, initialDraft = {}) {
  const task = await leaveDuringSave(t, initialDraft)
  await reopenTask(task.f, via)
  assert.equal(task.input("title"), "送信中の作業")
  return task
}

async function failAfterEditing(t, via) {
  const { f, input, finish } = await resumePendingTask(t, via)
  await f.title("次の作業")
  await f.typeInput("checklist-0", "次の確認")
  const edited = win.sessionStorage.getItem(draftKey)
  f.state.fail = true
  await finish()
  const retryButton = () => [...f.container.querySelectorAll("button")].find(b => b.textContent.includes("再試行する"))
  return { f, input, edited, retryButton }
}

function invalidTaskLink() {
  return Object.assign(Error("生のエラーメッセージ"), {
    status: 422,
    error: { code: "validation_failed", details: { external_url: ["生のフィールド詳細"] } },
  })
}

for (const via of ["続けて追加", "進む"]) {
  for (const timing of ["再開前", "プロジェクト読み込み中"]) {
    test(`${via}の${timing}に失敗した作業は通常の入力欄でリンクを直して再送できる`, async t => {
      const { f, input, finish, revision } = await leaveDuringSave(t, { externalUrl: "ftp://app.example/task" })
      f.state.fail = invalidTaskLink()
      if (timing === "再開前") {
        await finish()
        await reopenTask(f, via)
      } else {
        const project = Promise.withResolvers()
        f.state.detailPending = project.promise
        await reopenTask(f, via)
        assert.equal(f.state.detailReads, 2)
        assert.equal(f.container.querySelector("form"), null)
        await finish()
        await act(async () => { project.resolve() })
        await act(async () => { await new Promise(resolve => win.requestAnimationFrame(resolve)) })
      }

      assert.equal(input("title"), "送信中の作業")
      assert.equal(input("external_url"), "ftp://app.example/task")
      assert.equal(JSON.parse(win.sessionStorage.getItem(draftKey)).revision, revision)
      const notice = f.container.querySelector('[role="alert"]')?.textContent ?? ""
      assert.match(notice, /できませんでした|失敗/)
      assert.match(notice, /リンク/)
      assert.match(notice, /https:\/\//)
      assert.doesNotMatch(f.container.textContent, /生のエラーメッセージ|生のフィールド詳細|再試行する|破棄する/)
      assert.equal(input("previous_external_url"), undefined)
      assert.equal(f.container.querySelector('input[name="external_url"]').closest("details").open, true)
      assert.equal(f.state.writes, 1)

      const corrected = win.location.origin + "/task"
      await f.typeInput("external_url", corrected)
      f.state.fail = false
      assert.equal(f.buttons()[0].disabled, false)
      await act(async () => { f.buttons()[0].click(); f.submit() })
      assert.deepEqual(f.state.inputs, [f.state.inputs[0], { ...f.state.inputs[0], external_url: corrected }])
      assert.deepEqual(f.state.taskOwners, ["first", "first"])
      assert.deepEqual(f.state.paths, ["/projects/12?created=91"])
      assert.equal(win.sessionStorage.getItem(draftKey), null)
    })
  }
}

test("フォーム再開直後のサーバーエラーも例外の内容を表示しない", async t => {
  const { f, input, finish } = await resumePendingTask(t, "進む")
  f.state.fail = Object.assign(Error("生のエラーメッセージ"), { status: 500 })
  await finish()
  assert.match(f.container.querySelector('[role="alert"]')?.textContent ?? "", /できませんでした|失敗/)
  assert.doesNotMatch(f.container.textContent, /生のエラーメッセージ/)
  assert.equal(input("title"), "送信中の作業")
  assert.equal(f.buttons()[0].disabled, false)
})

test("再開前に失敗した未編集の作業は安全な案内を出し、同じ版を再送中は古い通知を表示しない", async t => {
  const { f, input, finish, revision } = await leaveDuringSave(t)
  f.state.fail = Object.assign(Error("生のエラーメッセージ"), { status: 500 })
  await finish()
  await reopenTask(f, "進む")
  assert.match(f.container.querySelector('[role="alert"]')?.textContent ?? "", /できませんでした|失敗/)
  assert.doesNotMatch(f.container.textContent, /生のエラーメッセージ|再試行する|破棄する/)
  const retry = Promise.withResolvers()
  f.state.fail = false
  f.state.pending = retry.promise
  await act(async () => f.buttons()[0].click())
  assert.deepEqual(f.state.inputs, [f.state.inputs[0], f.state.inputs[0]])
  win.history.back()
  await f.showDock()
  await reopenTask(f, "続けて追加")
  assert.equal(f.container.querySelector('[role="alert"]'), null)
  assert.equal(JSON.parse(win.sessionStorage.getItem(draftKey)).revision, revision)
  assert.equal(f.buttons()[0].disabled, true)
  await act(async () => { retry.resolve() })
  assert.equal(f.state.writes, 2)
  assert.equal(input("title"), "")
  assert.equal(f.container.querySelector('[role="alert"]'), null)
  assert.equal(win.sessionStorage.getItem(draftKey), null)
})

test("再開前に確定した失敗の通知と入力を別の利用者に引き継がない", async t => {
  const { f, input, finish } = await leaveDuringSave(t, { externalUrl: "ftp://app.example/task" })
  f.state.fail = invalidTaskLink()
  await finish()
  f.state.owner = "second"
  await reopenTask(f, "進む")
  assert.equal(input("title"), "")
  assert.equal(input("external_url"), "")
  assert.equal(f.container.querySelector('[role="alert"]'), null)
  assert.doesNotMatch(f.container.textContent, /送信中の作業|再試行する|破棄する/)
  await f.title("別の利用者の作業")
  assert.equal(f.buttons()[0].disabled, false)
  assert.deepEqual(f.state.taskOwners, ["first"])
})

test("先のリンクの入力エラーは安全な案内を出し、そのリンクだけを修正して再試行できる", async t => {
  const { f, input, finish } = await resumePendingTask(t, "続けて追加", { externalUrl: "ftp://app.example/task" })
  assert.equal(f.state.inputs[0].external_url, "ftp://app.example/task")
  await f.title("次の作業")
  await f.typeInput("external_url", win.location.origin + "/next")
  const edited = win.sessionStorage.getItem(draftKey)
  f.state.fail = invalidTaskLink()
  await finish()
  assert.doesNotMatch(f.container.textContent, /生のエラーメッセージ|生のフィールド詳細/)
  assert.match(f.container.textContent, /リンク/)
  assert.match(f.container.textContent, /https:\/\//)
  assert.equal(input("previous_external_url"), "ftp://app.example/task")
  const corrected = win.location.origin + "/task"
  await f.typeInput("previous_external_url", corrected)
  f.state.fail = false
  const retry = [...f.container.querySelectorAll("button")].find(b => b.textContent.includes("再試行する"))
  await act(async () => retry.click())
  assert.deepEqual(f.state.inputs, [f.state.inputs[0], { ...f.state.inputs[0], external_url: corrected }])
  assert.equal(input("title"), "次の作業")
  assert.equal(input("external_url"), win.location.origin + "/next")
  assert.equal(win.sessionStorage.getItem(draftKey), edited)
  assert.deepEqual(f.state.paths, [])
  assert.equal(f.buttons()[0].disabled, false)
})

test("先の作業と同じ内容に戻しても不正なリンクのままでは再送できない", async t => {
  const { f, input, finish } = await resumePendingTask(t, "進む", { externalUrl: "ftp://app.example/task" })
  await f.title("次の作業")
  f.state.fail = invalidTaskLink()
  await finish()
  await f.title("送信中の作業")
  assert.equal(input("previous_external_url"), "ftp://app.example/task")
  f.state.fail = false
  await act(async () => { f.buttons()[0].click(); f.submit() })
  assert.equal(f.state.writes, 1)
  assert.equal(f.buttons()[0].disabled, true)
  assert.deepEqual(f.state.paths, [])
  const retry = [...f.container.querySelectorAll("button")].find(b => b.textContent.includes("再試行する"))
  assert.equal(retry.disabled, true)
  await f.typeInput("previous_external_url", win.location.origin + "/fixed")
  assert.equal(retry.disabled, false)
  assert.equal(input("external_url"), "ftp://app.example/task")
})

test("送信中の入力をすべて空にして再度開いても先の結果を待ち、失敗時は次の入力を維持する", async t => {
  const { f, input, finish } = await resumePendingTask(t, "続けて追加", { sourceMemoText: "", checklist: [] })
  await f.title("")
  assert.equal(win.sessionStorage.getItem(draftKey), null)
  await f.leave()
  await f.renderOwner(f.state.owner)
  assert.equal(input("title"), "")
  assert.equal(f.container.querySelector("fieldset").disabled, false)
  await f.title("次の作業")
  const edited = win.sessionStorage.getItem(draftKey)
  await act(async () => { f.buttons()[0].click(); f.submit() })
  assert.equal(f.state.writes, 1)
  assert.equal(f.buttons()[0].disabled, true)
  f.state.fail = true
  await finish()
  assert.match(f.container.querySelector('[role="alert"]')?.textContent ?? "", /送信中の作業/)
  const buttons = [...f.container.querySelectorAll("button")]
  assert.equal(buttons.find(b => b.textContent.includes("再試行する")).disabled, false)
  assert.equal(buttons.find(b => b.textContent.includes("破棄する")).disabled, false)
  assert.equal(f.buttons()[0].disabled, true)
  assert.equal(input("title"), "次の作業")
  assert.equal(win.sessionStorage.getItem(draftKey), edited)
})

for (const result of ["保存成功", "送信待ち", "破棄"]) {
  test(`空のフォームで${result}が確定するとタブ内の復元情報を破棄する`, async t => {
    const { f, finish } = await resumePendingTask(t, "進む", { sourceMemoText: "", checklist: [] })
    await f.title("")
    assert.ok(readTaskDraftSnapshot("first")?.version)
    assert.equal(readTaskDraftSnapshot("second"), null)
    f.state.offline = result === "送信待ち"
    f.state.fail = result === "破棄"
    await finish()
    if (f.state.fail) {
      const discard = f.container.querySelector('button[aria-label="先ほどのタスクを破棄する"]')
      await act(async () => discard.click())
    }
    assert.equal(readTaskDraftSnapshot("first"), null)
    assert.equal(win.sessionStorage.getItem(draftKey), null)
  })
}

test("通常の追加でもリンクの422は応答の生文言を出さず修正方法を案内する", async t => {
  const f = await fixture(t)
  await f.title("リンクのある作業")
  await f.typeInput("external_url", "ftp://app.example/task")
  f.state.fail = invalidTaskLink()
  await act(async () => f.submit())
  const notice = f.container.querySelector('[role="alert"]').textContent
  assert.doesNotMatch(f.container.textContent, /生のエラーメッセージ|生のフィールド詳細/)
  assert.match(notice, /リンク/)
  assert.match(notice, /https:\/\//)
  assert.equal(JSON.parse(win.sessionStorage.getItem(draftKey)).title, "リンクのある作業")
})

test("次の作業を編集中に離脱しても、先の失敗は再開と再編集をまたいで解決できる", async t => {
  const { f, input, finish } = await resumePendingTask(t, "進む")
  await f.title("次の作業")
  await f.leave()
  f.state.fail = true
  await finish()
  for (const title of ["次の作業", "さらに編集した次の作業"]) {
    await f.renderOwner(f.state.owner)
    assert.equal(input("title"), title)
    assert.match(f.container.querySelector('[role="alert"]')?.textContent ?? "", /送信中の作業/)
    assert.equal(f.buttons()[0].disabled, true)
    const buttons = [...f.container.querySelectorAll("button")]
    const retry = buttons.find(b => b.textContent.includes("再試行する"))
    assert.equal(retry.disabled, false)
    assert.equal(buttons.find(b => b.textContent.includes("破棄する")).disabled, false)
    if (title === "次の作業") {
      await f.title("さらに編集した次の作業")
      await f.leave()
    } else {
      f.state.fail = false
      await act(async () => retry.click())
      assert.deepEqual(f.state.inputs, [f.state.inputs[0], f.state.inputs[0]])
      assert.equal(input("title"), title)
      assert.equal(f.buttons()[0].disabled, false)
      assert.equal(JSON.parse(win.sessionStorage.getItem(draftKey)).title, title)
    }
  }
})

test("編集した下書きを再び開いた後に先の保存が失敗しても、入力を消さずに先の作業を再試行できる", async t => {
  const { f, input, finish } = await resumePendingTask(t, "続けて追加")
  await f.title("次の作業")
  const edited = win.sessionStorage.getItem(draftKey)
  await f.leave()
  await f.renderOwner("first")
  assert.equal(input("title"), "次の作業")
  f.state.fail = true
  await finish()
  const notice = f.container.querySelector('[role="alert"]')?.textContent ?? ""
  assert.match(notice, /先ほどのタスクを追加できませんでした/)
  assert.match(notice, /送信中の作業/)
  f.state.fail = false
  const retry = [...f.container.querySelectorAll("button")].find(b => b.textContent.includes("再試行する"))
  assert.ok(retry)
  await act(async () => retry.click())
  assert.equal(f.state.writes, 2)
  assert.deepEqual(f.state.inputs[1], f.state.inputs[0])
  assert.equal(input("title"), "次の作業")
  assert.equal(win.sessionStorage.getItem(draftKey), edited)
  assert.deepEqual(f.state.paths, [])
})

test("編集した下書きを再び開いてサブタスクを元に戻すと、先の保存が完了するまで再送できない", async t => {
  const { f, input, finish } = await resumePendingTask(t, "進む")
  await f.typeInput("checklist-0", "次の確認")
  await f.leave()
  await f.renderOwner("first")
  assert.equal(input("checklist-0"), "次の確認")
  assert.equal(f.container.querySelector("fieldset").disabled, false)
  assert.equal(f.buttons()[0].disabled, true)
  await f.typeInput("checklist-0", "確認")
  assert.equal(f.buttons()[0].disabled, true)
  await act(async () => f.submit())
  assert.equal(f.state.writes, 1)
  await finish()
  assert.equal(input("title"), "")
  assert.equal(input("checklist-0"), undefined)
  assert.equal(win.sessionStorage.getItem(draftKey), null)
})

test("保存失敗後に同じ内容へ戻したら通常の追加ボタンだけで一度だけ再送できる", async t => {
  const { f, retryButton } = await failAfterEditing(t, "進む")
  assert.ok(retryButton())
  await f.title("送信中の作業")
  assert.ok(retryButton(), "サブタスクがまだ異なる")
  await f.typeInput("checklist-0", "確認")
  assert.ok(!retryButton())
  assert.equal(f.buttons()[0].disabled, false)
  f.state.fail = false
  await act(async () => { f.buttons()[0].click(); f.submit() })
  assert.equal(f.state.writes, 2)
  assert.deepEqual(f.state.inputs[1], f.state.inputs[0])
  assert.equal(win.sessionStorage.getItem(draftKey), null)
  assert.deepEqual(f.state.paths, ["/projects/12?created=91"])
})

test("先の作業の再試行中だけ別の作業の入力と送信を止める", async t => {
  const { f, input, edited, retryButton } = await failAfterEditing(t, "続けて追加")
  const pending = Promise.withResolvers()
  f.state.pending = pending.promise
  f.state.fail = false
  await act(async () => retryButton().click())
  assert.equal(f.container.querySelector("fieldset").disabled, true)
  assert.equal(f.buttons()[0].disabled, true)
  await act(async () => f.submit())
  assert.equal(f.state.writes, 2)
  await act(async () => pending.resolve())
  assert.equal(f.container.querySelector("fieldset").disabled, false)
  assert.equal(f.buttons()[0].disabled, false)
  assert.equal(input("title"), "次の作業")
  assert.equal(win.sessionStorage.getItem(draftKey), edited)
})

for (const via of ["続けて追加", "進む"]) {
  for (const offline of [false, true]) {
    const result = offline ? "オフライン待機" : "保存成功"
    test(`${via}で再開した未編集の作業は二重送信できず、${result}で表示と下書きが消える`, async t => {
      const { f, input, finish, revision } = await resumePendingTask(t, via)
      f.state.offline = offline
      assert.equal(JSON.parse(win.sessionStorage.getItem(draftKey)).revision, revision)
      assert.equal(input("source_memo"), "説明")
      assert.equal(input("checklist-0"), "確認")
      assert.equal(f.buttons()[0].disabled, true)
      await act(async () => { f.buttons()[0].click(); f.submit() })
      assert.equal(f.state.writes, 1)
      await finish()
      assert.equal(win.sessionStorage.getItem(draftKey), null)
      assert.equal(input("title"), "")
      assert.equal(input("source_memo"), "")
      assert.equal(input("checklist-0"), undefined)
      assert.equal(f.buttons()[0].disabled, true)
      await act(async () => f.submit())
      assert.equal(f.state.writes, 1)
    })

    test(`${via}でタイトル前後の空白だけを変えても${result}後に同じ作業を再送できない`, async t => {
      const { f, input, finish } = await resumePendingTask(t, via)
      f.state.offline = offline
      await f.title("　送信中の作業 ")
      await finish()
      assert.equal(input("title"), "")
      assert.equal(win.sessionStorage.getItem(draftKey), null)
      await act(async () => f.submit())
      assert.equal(f.state.writes, 1)
    })

    test(`${via}で再開して編集した作業は、前の${result}後も残る`, async t => {
      const { f, input, finish, revision } = await resumePendingTask(t, via)
      f.state.offline = offline
      assert.equal(f.container.querySelector("fieldset").disabled, false)
      await f.title("次の作業")
      const edited = JSON.parse(win.sessionStorage.getItem(draftKey))
      assert.notEqual(edited.revision, revision)
      assert.equal(f.buttons()[0].disabled, true)
      await act(async () => f.submit())
      assert.equal(f.state.writes, 1)
      await finish()
      assert.equal(input("title"), "次の作業")
      assert.equal(input("source_memo"), "説明")
      assert.equal(input("checklist-0"), "確認")
      assert.deepEqual(JSON.parse(win.sessionStorage.getItem(draftKey)), edited)
      assert.equal(f.buttons()[0].disabled, false)
      assert.equal(f.state.writes, 1)
    })
  }

  test(`${via}でタイトル途中に加えた空白は保存成功後も下書きに残る`, async t => {
    const { f, input, finish } = await resumePendingTask(t, via)
    await f.title("送信中の 作業")
    await finish()
    assert.equal(input("title"), "送信中の 作業")
    assert.equal(JSON.parse(win.sessionStorage.getItem(draftKey)).title, "送信中の 作業")
    assert.equal(f.buttons()[0].disabled, false)
  })

  test(`${via}で次の作業を先に送ろうとしても、前の失敗を再試行してから一度だけ送れる`, async t => {
    const { f, input, finish } = await resumePendingTask(t, via)
    await f.title("次の作業")
    // A second request would return immediately, before the first finishes.
    f.state.pending = null
    await act(async () => { f.buttons()[0].click(); f.submit() })
    assert.equal(f.state.writes, 1)
    assert.deepEqual(f.state.paths, [])
    assert.equal(f.buttons()[0].disabled, true)
    assert.equal(f.container.querySelector("fieldset").disabled, false)
    await f.typeInput("checklist-0", "続けて編集")
    const edited = win.sessionStorage.getItem(draftKey)
    f.state.fail = true
    await finish()
    assert.match(f.container.querySelector('[role="alert"]').textContent, /送信中の作業/)
    assert.equal(f.buttons()[0].disabled, true)
    const retry = [...f.container.querySelectorAll("button")].find(b => b.textContent.includes("再試行する"))
    assert.equal(retry.disabled, false)
    f.state.fail = false
    await act(async () => retry.click())
    assert.deepEqual(f.state.inputs, [f.state.inputs[0], f.state.inputs[0]])
    assert.deepEqual(f.state.paths, [])
    assert.equal(input("checklist-0"), "続けて編集")
    assert.equal(win.sessionStorage.getItem(draftKey), edited)
    assert.equal(f.buttons()[0].disabled, false)
    await act(async () => { f.buttons()[0].click(); f.submit() })
    assert.deepEqual(f.state.inputs.map(task => task.title), ["送信中の作業", "送信中の作業", "次の作業"])
    assert.deepEqual(f.state.inputs[2].checklist, ["続けて編集"])
    assert.deepEqual(f.state.paths, ["/projects/12?created=91"])
    assert.equal(win.sessionStorage.getItem(draftKey), null)
  })

  test(`${via}で先に失敗が確定したら、その作業を明示的に破棄するまで次の作業を送れない`, async t => {
    const { f, input, retryButton } = await failAfterEditing(t, via)
    f.state.fail = false
    await act(async () => { f.buttons()[0].click(); f.submit() })
    assert.equal(f.state.writes, 1)
    assert.equal(f.buttons()[0].disabled, true)
    assert.equal(retryButton().disabled, false)
    assert.equal(f.container.querySelector("fieldset").disabled, false)
    await f.title("更新した次の作業")
    const edited = win.sessionStorage.getItem(draftKey)
    const discard = [...f.container.querySelectorAll("button")].find(b => b.textContent.includes("破棄する"))
    assert.ok(discard)
    await act(async () => discard.click())
    assert.equal(retryButton(), undefined)
    assert.equal(f.container.querySelector('[role="alert"]'), null)
    assert.equal(input("title"), "更新した次の作業")
    assert.equal(win.sessionStorage.getItem(draftKey), edited)
    assert.equal(f.state.writes, 1)
    assert.deepEqual(f.state.paths, [])
    assert.equal(f.buttons()[0].disabled, false)
    await act(async () => { f.buttons()[0].click(); f.submit() })
    assert.deepEqual(f.state.inputs.map(task => task.title), ["送信中の作業", "更新した次の作業"])
    assert.deepEqual(f.state.paths, ["/projects/12?created=91"])
    assert.equal(win.sessionStorage.getItem(draftKey), null)
  })

  test(`${via}で再編集後に先の保存が失敗したら、入力を残して先の作業だけ再試行できる`, async t => {
    const { f, input, edited, retryButton } = await failAfterEditing(t, via)
    const notice = f.container.querySelector('[role="alert"]')?.textContent ?? ""
    assert.match(notice, /先ほどのタスクを追加できませんでした/)
    assert.match(notice, /送信中の作業/)
    assert.equal(input("title"), "次の作業")
    assert.equal(win.sessionStorage.getItem(draftKey), edited)
    const retry = retryButton()
    assert.ok(retry)
    f.state.fail = false
    await act(async () => { retry.click(); retry.click() })
    assert.deepEqual(f.state.taskOwners, ["first", "first"])
    assert.deepEqual(f.state.inputs[1], f.state.inputs[0])
    assert.doesNotMatch(f.container.textContent, /先ほどのタスクを追加できませんでした/)
    assert.equal(input("title"), "次の作業")
    assert.equal(input("checklist-0"), "次の確認")
    assert.equal(win.sessionStorage.getItem(draftKey), edited)
    assert.deepEqual(f.state.paths, [])
    assert.deepEqual(f.state.replacements, [])
  })

  test(`${via}で先の作業の再試行に失敗しても入力を維持し、オフライン待機が確定すると再試行を終える`, async t => {
    const { f, input, edited, retryButton } = await failAfterEditing(t, via)
    assert.ok(retryButton())
    await act(async () => retryButton().click())
    assert.deepEqual(f.state.inputs[1], f.state.inputs[0])
    assert.equal(input("title"), "次の作業")
    assert.equal(win.sessionStorage.getItem(draftKey), edited)
    assert.equal(retryButton()?.disabled, false)
    assert.equal(f.buttons()[0].disabled, true)
    f.state.fail = false
    f.state.offline = true
    await act(async () => retryButton().click())
    assert.deepEqual(f.state.taskOwners, ["first", "first", "first"])
    assert.deepEqual(f.state.inputs[2], f.state.inputs[0])
    assert.equal(retryButton(), undefined)
    assert.equal(f.buttons()[0].disabled, false)
    assert.equal(input("title"), "次の作業")
    assert.equal(win.sessionStorage.getItem(draftKey), edited)
    assert.deepEqual(f.state.paths, [])
    assert.deepEqual(f.state.replacements, [])
  })

  test(`${via}で先の保存失敗を表示中にログアウトしたら古い通知から再試行できない`, async t => {
    const { f, retryButton } = await failAfterEditing(t, via)
    const retry = retryButton()
    assert.ok(retry)
    win.localStorage.setItem(draftKey + ".epoch", "signed-out")
    f.state.fail = false
    await act(async () => retry.click())
    assert.deepEqual(f.state.taskOwners, ["first"])
  })

  test(`${via}で再編集後にアカウントを切り替えると前の保存失敗を引き継がない`, async t => {
    const { f, input, finish } = await resumePendingTask(t, via)
    await f.title("次の作業")
    await f.renderOwner("second")
    await f.title("別の利用者の作業")
    f.state.fail = true
    await finish()
    assert.equal(input("title"), "別の利用者の作業")
    assert.equal(JSON.parse(win.sessionStorage.getItem(draftKey)).ownerId, "second")
    assert.doesNotMatch(f.container.textContent, /送信中の作業|次の作業|追加できませんでした|再試行する/)
    assert.equal(f.container.querySelector('[role="alert"]'), null)
    assert.deepEqual(f.state.taskOwners, ["first"])
  })

  test(`${via}で再開して空のサブタスクを増減しても同じ作業は再送できない`, async t => {
    const { f, input, finish } = await resumePendingTask(t, via)
    const add = [...f.container.querySelectorAll("button")].find(b => b.textContent.includes("項目追加"))
    await act(async () => add.click())
    assert.equal(input("checklist-1"), "")
    await act(async () => { f.buttons()[0].click(); f.submit() })
    assert.equal(f.state.writes, 1)
    assert.equal(f.buttons()[0].disabled, true)
    await f.typeInput("checklist-1", "  ")
    assert.equal(f.buttons()[0].disabled, true)
    await act(async () => f.container.querySelector('button[aria-label="サブタスク2を削除"]').click())
    assert.equal(input("checklist-1"), undefined)
    assert.equal(f.buttons()[0].disabled, true)
    await act(async () => add.click())
    await finish()
    assert.equal(f.state.writes, 1)
    assert.equal(input("title"), "")
    assert.equal(win.sessionStorage.getItem(draftKey), null)
  })

  test(`${via}で追加したサブタスクを空に戻したら再送できず、保存後に下書きも残らない`, async t => {
    const { f, input, finish } = await resumePendingTask(t, via)
    const add = [...f.container.querySelectorAll("button")].find(b => b.textContent.includes("項目追加"))
    await act(async () => add.click())
    await f.typeInput("checklist-1", "入力して取り消す")
    assert.equal(input("checklist-1"), "入力して取り消す")
    assert.equal(f.buttons()[0].disabled, true)
    await f.typeInput("checklist-1", "")
    assert.equal(input("checklist-1"), "")
    assert.equal(f.buttons()[0].disabled, true)
    await act(async () => f.submit())
    assert.equal(f.state.writes, 1)
    await finish()
    assert.equal(input("title"), "")
    assert.equal(win.sessionStorage.getItem(draftKey), null)
  })

  test(`${via}で再開して追加したサブタスクの入力は先の保存後も残る`, async t => {
    const { f, input, finish } = await resumePendingTask(t, via)
    const add = [...f.container.querySelectorAll("button")].find(b => b.textContent.includes("項目追加"))
    await act(async () => add.click())
    assert.equal(f.buttons()[0].disabled, true)
    await f.typeInput("checklist-1", "追記した内容")
    assert.equal(f.buttons()[0].disabled, true)
    await finish()
    assert.equal(f.buttons()[0].disabled, false)
    assert.equal(input("title"), "送信中の作業")
    assert.equal(input("checklist-1"), "追記した内容")
    assert.deepEqual(JSON.parse(win.sessionStorage.getItem(draftKey)).checklist, ["確認", "追記した内容"])
    assert.equal(f.state.writes, 1)
  })

  test(`${via}で再開した作業は保存失敗後に再試行できる`, async t => {
    const { f, input, finish } = await resumePendingTask(t, via)
    f.state.fail = via === "進む" ? "empty" : true
    assert.equal(f.buttons()[0].disabled, true)
    await finish()
    assert.match(f.container.querySelector('[role="alert"]')?.textContent ?? "", /作業を.*できませんでした/)
    assert.equal(input("title"), "送信中の作業")
    assert.equal(JSON.parse(win.sessionStorage.getItem(draftKey)).title, "送信中の作業")
    assert.equal(f.buttons()[0].disabled, false)
    f.state.fail = false
    await act(async () => f.submit())
    assert.equal(f.state.writes, 2)
    assert.equal(win.sessionStorage.getItem(draftKey), null)
  })
}

test("失効前のフォームで再入力しても新しい世代の下書きとして保存・送信しない", async t => {
  const key = "renote.task.create-draft"
  t.after(() => win.localStorage.removeItem(key + ".epoch"))
  const f = await fixture(t)
  await f.title("入力中")
  win.localStorage.setItem(key + ".epoch", "signed-out")
  await f.title("入力中の追記")
  await act(async () => f.submit())
  assert.equal(f.state.writes, 0)
  assert.equal(win.sessionStorage.getItem(key), null)
})

test("新規作成: 新規タスクとフッターの追加ボタンを表示し、未入力では送信しない", async t => {
  const f = await fixture(t)
  assert.equal(f.buttons().length, 1)
  assert.ok(f.buttons().every(button => button.textContent === "タスクを追加する" && button.disabled))
  assert.equal(f.buttons()[0].form, f.container.querySelector("form"))
  assert.match(f.container.textContent, /新規タスク/)
  assert.doesNotMatch(f.container.textContent, /保存後のステータス|担当者|優先度/)
  await act(async () => f.submit())
  assert.equal(f.state.writes, 0)
})

test("新規作成: フッターから1回だけ作成し、保存中は閉じずに待機する", async t => {
  const f = await fixture(t)
  await f.title("保存確認用Task")
  let finish
  f.state.pending = new Promise(resolve => { finish = resolve })
  await act(async () => { f.buttons()[0].click(); f.submit() })
  assert.equal(f.state.writes, 1)
  assert.ok(f.buttons().every(button => button.disabled && button.textContent === "追加中…"))
  assert.equal(f.container.querySelector("fieldset").disabled, true)
  assert.deepEqual(f.state.paths, [])
  await act(async () => f.state.closeDrawer())
  assert.deepEqual(f.state.replacements, [])
  await act(async () => finish())
  assert.deepEqual(f.state.paths, ["/projects/12?created=91"])
  assert.equal(f.state.inputs[0].title, "保存確認用Task")
  assert.equal(f.state.inputs[0].status, undefined)
  assert.equal(f.state.inputs[0].status_option_id, undefined)
  await act(async () => f.submit())
  assert.equal(f.state.writes, 1)
})

test("新規作成: 保存失敗では入力を保持し、再試行できる", async t => {
  const f = await fixture(t)
  await f.title("入力を残すTask")
  f.state.fail = true
  await act(async () => f.buttons().at(-1).click())
  assert.match(f.container.querySelector('[role="alert"]').textContent, /保存できませんでした/)
  assert.ok(document.activeElement === f.container.querySelector('[role="alert"]'))
  assert.ok(f.state.scrolls.some(item => item.element === f.container.querySelector('[role="alert"]') && item.options.block === "center"))
  assert.equal(f.container.querySelector('input[name="title"]').value, "入力を残すTask")
  assert.deepEqual(f.state.paths, [])
  f.state.fail = false
  await act(async () => f.buttons()[0].click())
  assert.equal(f.state.writes, 2)
  assert.deepEqual(f.state.paths, ["/projects/12?created=91"])
})

test("保存後: サーバー取得済みのProject固有のステータス名を表示する", async t => {
  const f = await fixture(t, TaskCreatedNotice, { taskId: "91", taskTitle: "保存確認用Task", task: { status: "pending", status_option: { id: "101", key: "ready", name: "着手前", color: "gray", category: "todo", position: 0, canonical_status: "pending" } } })
  assert.match(f.container.textContent, /保存しました/)
  assert.match(f.container.textContent, /現在のステータス/)
  assert.match(f.container.textContent, /着手前/)
  assert.doesNotMatch(f.container.textContent, /Ready/)
})

test("オフライン送信待ちはサーバーへの保存成功として扱わない", async t => {
  const f = await fixture(t)
  await f.title("送信待ちTask")
  f.state.offline = true
  await act(async () => f.buttons()[0].click())
  assert.equal(f.state.writes, 1)
  assert.deepEqual(f.state.paths, ["/projects/12"])
  assert.doesNotMatch(f.container.textContent, /保存しました/)
})

test("保存後: ステータス未取得でも確認中のままにせず、詳細への導線を示す", async t => {
  const f = await fixture(t, TaskCreatedNotice, { taskId: "91" })
  assert.match(f.container.textContent, /ステータスは「詳細を開く」で確認できます/)
  assert.doesNotMatch(f.container.textContent, /Ready|確認中/)
  assert.equal(f.container.querySelector("a").getAttribute("href"), "/tasks/91")
})

test("onCreated利用時は保存完了後にフォームを再利用できる", async t => {
  const created = []
  const f = await fixture(t, NewTaskClient, { fixedProjectId: "12", onCreated: task => created.push(task) })
  await f.title("コールバック確認Task")
  await act(async () => { f.buttons()[0].click(); f.submit() })
  assert.equal(created.length, 1)
  assert.equal(f.state.writes, 1)
  assert.deepEqual(f.state.paths, [])
  assert.ok(f.buttons().every(button => !button.disabled && button.textContent === "タスクを追加する"))
  assert.equal(f.container.querySelector("fieldset").disabled, false)
  await f.title("次のTask")
  await act(async () => f.buttons()[0].click())
  assert.equal(created.length, 2)
  assert.equal(f.state.inputs[1].title, "次のTask")
})

test("個別Projectが有効なら空の一覧が返っても作成画面から追い出さない", async t => {
  const f = await fixture(t, ProjectNewTaskClient, { projectId: "12" }, s => { s.projectList = [] })
  assert.equal(f.state.detailReads, 1)
  assert.ok(f.container.querySelector('input[name="title"]'))
  await f.title("途中の入力")
  assert.deepEqual(f.state.replacements, [])
  assert.equal(f.state.listReads, 0, "個別Project取得後に一覧で存在を判定しない")
  assert.equal(f.container.querySelector('input[name="title"]').value, "途中の入力")
})

test("遅い一覧応答で入力中・保存中・保存後の遷移を上書きしない", async t => {
  let finishList, finishSave
  const list = new Promise(resolve => { finishList = resolve })
  const f = await fixture(t, ProjectNewTaskClient, { projectId: "12" }, s => { s.listPending = list })
  await f.title("保存中も残すTask")
  f.state.pending = new Promise(resolve => { finishSave = resolve })
  await act(async () => f.buttons()[0].click())
  assert.equal(f.state.writes, 1)
  await act(async () => finishList([]))
  assert.deepEqual(f.state.replacements, [])
  assert.deepEqual(f.state.paths, [])
  assert.equal(f.container.querySelector('input[name="title"]').value, "保存中も残すTask")
  await act(async () => finishSave())
  assert.deepEqual(f.state.paths, ["/projects/12?created=91"])
  assert.deepEqual(f.state.replacements, [])
})

for (const status of [404, 403, 503]) {
  test(`個別Project取得${status}ではエラーと戻る導線を表示し、自動遷移も作成もしない`, async t => {
    const f = await fixture(t, ProjectNewTaskClient, { projectId: "12" }, s => { s.detailError = { status } })
    assert.match(f.container.textContent, /プロジェクトを開けませんでした/)
    assert.equal(f.container.querySelector("form"), null)
    assert.equal(f.state.writes, 0)
    assert.equal(f.state.listReads, 0)
    assert.deepEqual(f.state.paths, [])
    assert.deepEqual(f.state.replacements, [])
    assert.equal(f.container.querySelector('a[href="/projects"]').textContent, "プロジェクト一覧へ")
    assert.match(f.container.textContent, status === 404 ? /見つかりません/ : /通信状態を確認/)
  })
}


test("説明・期日・サブタスクを既存POST payloadへ送り、欠落レスポンスでも完了する", async t => {
  const f = await fixture(t)
  await f.title("配信前に確認")
  async function input(selector, value) {
    await act(async () => {
      const el = f.container.querySelector(selector)
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value").set.call(el, value)
      el.dispatchEvent(new win.Event("input", { bubbles: true }))
    })
  }
  await input('textarea[name="source_memo"]', "本文を確認する")
  await input('input[name="scheduled_at"]', "2026-11-25T20:00")
  const add = [...f.container.querySelectorAll("button")].find(b => b.textContent.includes("項目追加"))
  await act(async () => add.click())
  await input('input[name="checklist-0"]', "  誤字を確認  ")
  assert.match(f.container.textContent, /サブタスク.*1件/)
  await act(async () => f.buttons()[0].click())
  assert.equal(f.state.writes, 1)
  assert.equal(f.state.inputs[0].source_memo_text, "本文を確認する")
  assert.equal(f.state.inputs[0].description, "本文を確認する")
  assert.equal(f.state.inputs[0].scheduled_at, "2026-11-25T20:00")
  assert.deepEqual(f.state.inputs[0].checklist, ["誤字を確認"])
  assert.deepEqual(f.state.paths, ["/projects/12?created=91"])
})

test("シートをキャンセルしても作成せずProjectタスクタブへ戻る", async t => {
  const f = await fixture(t)
  await f.title("保存前の入力")
  const cancel = [...f.container.querySelectorAll("button")].find(b => b.textContent === "キャンセル")
  await act(async () => cancel.click())
  assert.deepEqual(f.state.replacements, ["/projects/12"])
  assert.equal(f.state.writes, 0)
})


test("サブタスクは20件までで、削除して追加し直せる", async t => {
  const f = await fixture(t)
  const add = [...f.container.querySelectorAll("button")].find(b => b.textContent.includes("項目追加"))
  for (let i = 0; i < 20; i++) await act(async () => add.click())
  assert.equal(f.container.querySelectorAll('input[name^="checklist-"]').length, 20)
  assert.equal(add.disabled, true)
  await act(async () => f.container.querySelector('button[aria-label="サブタスク1を削除"]').click())
  assert.equal(add.disabled, false)
  assert.equal(f.container.querySelectorAll('input[name^="checklist-"]').length, 19)
})

test("タイトル入力のEnterでは暗黙に追加せず、IME確定は妨げない", async t => {
  const f = await fixture(t)
  await f.title("入力中")
  const input = f.container.querySelector('input[name="title"]')
  const enter = new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
  await act(async () => input.dispatchEvent(enter))
  assert.equal(enter.defaultPrevented, true)
  const ime = new win.KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true })
  await act(async () => input.dispatchEvent(ime))
  assert.equal(ime.defaultPrevented, false)
  assert.equal(f.state.writes, 0)
})


test("m1: 送信直後と保存中のDrawer閉鎖要求は再描画前から遮断する", async t => {
  const f = await fixture(t)
  await f.title("保存中に閉じない")
  let finish
  f.state.pending = new Promise(resolve => { finish = resolve })
  await act(async () => { f.submit(); f.state.closeDrawer() })
  assert.deepEqual(f.state.replacements, [])
  assert.equal(f.state.backdrop.isDismissable, false)
  assert.equal(f.state.backdrop.isKeyboardDismissDisabled, true)
  for (let i = 0; i < 3; i++) await act(async () => f.state.closeDrawer())
  assert.deepEqual(f.state.replacements, [])
  assert.equal(f.state.writes, 1)
  await act(async () => finish())
  assert.deepEqual(f.state.paths, ["/projects/12?created=91"])
})

test("m2: 入力後は背景dismissを無効にし、明示キャンセルと空欄でのdismissを維持する", async t => {
  const f = await fixture(t)
  assert.equal(f.state.backdrop.isDismissable, true)
  await f.title("入力を保護")
  assert.equal(f.state.backdrop.isDismissable, false)
  assert.equal(f.state.backdrop.isKeyboardDismissDisabled, false)
  await f.title("")
  assert.equal(f.state.backdrop.isDismissable, true)
  const description = f.container.querySelector('textarea[name="source_memo"]')
  await act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value").set.call(description, "説明だけでも保護")
    description.dispatchEvent(new win.Event("input", { bubbles: true }))
  })
  assert.equal(f.state.backdrop.isDismissable, false)
  const cancel = [...f.container.querySelectorAll("button")].find(b => b.textContent === "キャンセル")
  await act(async () => cancel.click())
  assert.deepEqual(f.state.replacements, ["/projects/12"])
  assert.equal(f.state.writes, 0)
})

test("m3: 前の行を削除しても編集中の行DOM・値・選択位置を維持しIDは送らない", async t => {
  const f = await fixture(t)
  await f.title("サブタスク編集")
  const add = [...f.container.querySelectorAll("button")].find(b => b.textContent.includes("項目追加"))
  for (let i = 0; i < 3; i++) await act(async () => add.click())
  const rows = [...f.container.querySelectorAll('input[name^="checklist-"]')]
  for (let i = 0; i < rows.length; i++) await act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value").set.call(rows[i], ["最初", "途中", "変換中の行"][i])
    rows[i].dispatchEvent(new win.Event("input", { bubbles: true }))
  })
  rows[2].focus(); rows[2].setSelectionRange(2, 4)
  await act(async () => f.container.querySelector('button[aria-label="サブタスク1を削除"]').click())
  const remaining = [...f.container.querySelectorAll('input[name^="checklist-"]')]
  assert.ok(remaining[0] === rows[1], "途中の行のDOMを維持する")
  assert.ok(remaining[1] === rows[2], "編集中の行のDOMを維持する")
  assert.equal(remaining[1].value, "変換中の行")
  assert.equal(remaining[1].selectionStart, 2)
  assert.equal(remaining[1].selectionEnd, 4)
  await act(async () => f.buttons()[0].click())
  assert.deepEqual(f.state.inputs[0].checklist, ["途中", "変換中の行"])
})

test("m3: 旧draftの項目と追加行もIDが衝突せず、draftは文字列配列のまま", async t => {
  const f = await fixture(t, NewTaskClient, { fixedProjectId: "12" }, () => {
    win.sessionStorage.setItem("renote.task.create-draft", JSON.stringify({ ownerId: "first", projectId: "12", title: "復元", checklist: ["前", "後"] }))
  })
  const original = f.container.querySelector('input[name="checklist-1"]')
  const add = [...f.container.querySelectorAll("button")].find(b => b.textContent.includes("項目追加"))
  await act(async () => add.click())
  const added = f.container.querySelector('input[name="checklist-2"]')
  await act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value").set.call(added, "新規")
    added.dispatchEvent(new win.Event("input", { bubbles: true }))
  })
  await act(async () => f.container.querySelector('button[aria-label="サブタスク1を削除"]').click())
  assert.ok(f.container.querySelector('input[name="checklist-0"]') === original)
  assert.ok(f.container.querySelector('input[name="checklist-1"]') === added)
  assert.deepEqual(JSON.parse(win.sessionStorage.getItem("renote.task.create-draft")).checklist, ["後", "新規"])
})

async function chooseStatus(f, value) {
  const select = f.container.querySelector('select[name="status"]')
  assert.ok(select)
  await act(async () => {
    select.value = value
    select.dispatchEvent(new win.Event("change", { bubbles: true }))
  })
}

test("新規タスクはプロジェクトの初期状態を表示し、同じ進行中でも選んだ項目を1回で送信する", async t => {
  const f = await fixture(t, ProjectNewTaskClient, { projectId: "12" }, state => {
    state.created = { status: "in_progress", status_option: { id: "13" } }
    state.detail = async () => ({ id: "12", name: "企画", status_options: [
      { id: "11", name: "作業中", canonical_status: "in_progress" },
      { id: "12", name: "着手前", canonical_status: "pending" },
      { id: "13", name: "校正中", canonical_status: "in_progress" },
    ] })
  })
  const select = f.container.querySelector('select[name="status"]')
  assert.ok(select)
  assert.equal(select.value, "12")
  assert.match(select.textContent, /校正中/)
  await chooseStatus(f, "13")
  assert.equal(f.state.backdrop.isDismissable, false)
  assert.equal(JSON.parse(win.sessionStorage.getItem("renote.task.create-draft")).statusValue, "13")
  await f.title("新作記事")
  await act(async () => f.submit())
  assert.equal(f.state.writes, 1)
  assert.equal(f.state.inputs[0].status_option_id, "13")
  assert.deepEqual(f.state.paths, ["/projects/12?created=91"])
  assert.equal(win.sessionStorage.getItem("renote.task.create-draft"), null)
})

test("標準ステータスを下書きから復元し、オフラインでも選択を送信内容に残す", async t => {
  const f = await fixture(t, NewTaskClient, { fixedProjectId: "12" }, state => {
    state.offline = true
    win.sessionStorage.setItem("renote.task.create-draft", JSON.stringify({ ownerId: "first", projectId: "12", title: "復元", statusValue: "approved" }))
  })
  assert.equal(f.container.querySelector('select[name="status"]')?.value, "approved")
  await act(async () => f.submit())
  assert.equal(f.state.inputs[0].status, "approved")
  assert.equal(f.state.inputs[0].status_option_id, undefined)
  assert.deepEqual(f.state.paths, ["/projects/12"])
})

test("削除済みのステータスを復元したときは再選択まで送信しない", async t => {
  const f = await fixture(t, NewTaskClient, { fixedProjectId: "12" }, () => {
    win.sessionStorage.setItem("renote.task.create-draft", JSON.stringify({ ownerId: "first", projectId: "12", title: "復元", statusValue: "999" }))
  })
  assert.match(f.container.textContent, /選び直し/)
  assert.ok(f.buttons()[0].disabled)
  await act(async () => f.submit())
  assert.equal(f.state.writes, 0)
  await chooseStatus(f, "pending")
  await act(async () => f.submit())
  assert.equal(f.state.writes, 1)
  assert.equal(f.state.inputs[0].status_option_id, undefined)
})

for (const value of ["approved", "13"]) test(`指定したステータスが反映されないときは再作成せず保存通知に引き継ぐ (${value})`, async t => {
  const statusOptions = value === "13" ? [
    { id: "12", name: "着手前", canonical_status: "pending" },
    { id: "13", name: "保留", canonical_status: "pending" },
  ] : []
  const f = await fixture(t, NewTaskClient, { fixedProjectId: "12", statusOptions }, state => {
    if (statusOptions.length) state.created = { status_option: statusOptions[0] }
  })
  await chooseStatus(f, value)
  await f.title("確認する")
  await act(async () => f.submit())
  assert.equal(f.state.writes, 1)
  assert.equal(win.sessionStorage.getItem("renote.task.create-draft"), null)
  assert.deepEqual(f.state.paths, ["/projects/12?created=91&status_mismatch=91"])
})

test("保存通知でステータスの不一致と詳細への導線を示す", async t => {
  const f = await fixture(t, TaskCreatedNotice, { taskId: "91", task: { status: "pending" } }, state => {
    state.search = "?created=91&status_mismatch=91"
  })
  assert.match(f.container.querySelector('[role="alert"]')?.textContent ?? "", /選択したステータス/)
  assert.equal(f.container.querySelector("a")?.getAttribute("href"), "/tasks/91")
  assert.match(f.container.textContent, /現在のステータス/)
})
