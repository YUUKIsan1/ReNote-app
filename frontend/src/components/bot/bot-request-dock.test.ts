import assert from "node:assert/strict"
import { setPostsEnabled } from "../../../test/posts-flag.ts"
import { appendOvernightNote, LEGACY_OVERNIGHT_INSTRUCTION, OVERNIGHT_INSTRUCTION } from "../../../../shared/bot-overnight.ts"
import { completionDeadline, localDeadlineValue } from "../../lib/bot/conversations.ts"
import { botRequestKeepsTaskOpen, botRequestSourceFromLocation } from "../../lib/bot/request-source.ts"
import { after, test, type TestContext } from "node:test"
import { createRequire } from "node:module"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const frontend = fileURLToPath(new URL("../../../", import.meta.url))
const requireFrontend = createRequire(join(frontend, "package.json"))
const { build, stop } = requireFrontend("esbuild")
const { Window } = requireFrontend("happy-dom")
const dir = mkdtempSync(join(tmpdir(), "renote-bot-request-dock-"))
after(() => { stop(); rmSync(dir, { recursive: true, force: true }) })
const previousFlag = process.env.NEXT_PUBLIC_BOT_REQUESTS_UI_ENABLED
const previousWorkers = process.env.NEXT_PUBLIC_WORKERS_API_URL
const previousAssignees = process.env.NEXT_PUBLIC_BOT_REQUEST_ASSIGNEES_ENABLED
process.env.NEXT_PUBLIC_BOT_REQUEST_ASSIGNEES_ENABLED = "true"
process.env.NEXT_PUBLIC_BOT_REQUESTS_UI_ENABLED = "true"
process.env.NEXT_PUBLIC_WORKERS_API_URL = "https://workers.example"
after(() => {
  process.env.NEXT_PUBLIC_BOT_REQUESTS_UI_ENABLED = previousFlag
  process.env.NEXT_PUBLIC_WORKERS_API_URL = previousWorkers
  if (previousAssignees === undefined) delete process.env.NEXT_PUBLIC_BOT_REQUEST_ASSIGNEES_ENABLED
  else process.env.NEXT_PUBLIC_BOT_REQUEST_ASSIGNEES_ENABLED = previousAssignees
})

const outfile = join(dir, "fixture.cjs")
await build({
  define: { "process.env.NEXT_PUBLIC_MASCOT_ENABLED": JSON.stringify("true") },
  absWorkingDir: frontend,
  outfile,
  platform: "node",
  format: "cjs",
  bundle: true,
  logLevel: "silent",
  stdin: {
    contents: `export { act, createElement } from "react"; export { createRoot } from "react-dom/client"; export { BotRequestDockProvider } from "./src/components/bot/BotRequestDockProvider"; export { TaskDetailDialog } from "./src/components/tasks/TaskDetailDialog"; export { CreateFab } from "./src/components/dashboard/CreateFab";
      export { GuestGateProvider } from "./src/lib/auth/guest-gate";
      export { CalendarClient } from "./src/components/calendar/CalendarClient"; export {SheetBotRequests} from "./src/components/sheets/SheetBotRequests";`,
    resolveDir: frontend,
    loader: "tsx",
  },
  plugins: [{
    name: "owner-boundaries",
    setup(bundle) {
      bundle.onResolve({ filter: /^(?:react|react-dom)(?:\/.*)?$/ }, args => ({ path: requireFrontend.resolve(args.path), external: true }))
      bundle.onResolve({ filter: /^(?:next\/(?:link|navigation)|@\/lib\/supabase\/client|@\/lib\/auth\/sign-out-client|@\/components\/(?:common\/ConfirmDialogProvider|memos\/QuickMemoProvider))$/ }, args => ({ path: args.path, namespace: "mock" }))
      bundle.onLoad({ filter: /.*/, namespace: "mock" }, args => ({
        contents: args.path === "next/navigation"
            ? `export const usePathname=()=>globalThis.__dockLocation?.pathname??"/dashboard";export const useSearchParams=()=>new URLSearchParams(globalThis.__dockLocation?.search??"");export const useRouter=()=>({push:path=>{globalThis.__dockDestination=path}});`
            : args.path === "next/link"
          ? `import React from "react"; export default function Link({ children, prefetch, onNavigate, ...props }) { return React.createElement("a", props, children); }`
          : args.path.endsWith("supabase/client")
            ? `export const createSupabaseBrowserClient=()=>globalThis.__botOwner.client;`
            : args.path.endsWith("sign-out-client")
              ? `export const signOutAndRedirect=async()=>{};`
              : args.path.endsWith("memos/QuickMemoProvider")
                ? `export const useQuickMemo=()=>({openQuickMemo:()=>{globalThis.__dockMemoOpened=true}});`
                : `export const useConfirmDialog=()=>async()=>false;`,
        loader: "js",
      }))
    },
  }],
})

const win = new Window({ url: "https://app.example/settings/bots" })
for (const name of ["window", "document", "navigator", "Node", "Element", "HTMLElement", "Event", "MouseEvent"]) {
  Object.defineProperty(globalThis, name, { configurable: true, value: name === "window" ? win : win[name] })
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true
after(() => win.happyDOM.close())

const { act, createElement, createRoot, BotRequestDockProvider, TaskDetailDialog, CreateFab, SheetBotRequests, GuestGateProvider, CalendarClient } = createRequire(import.meta.url)(outfile)
const requestId = "33333333-3333-4333-8333-333333333333"

function item(instruction: string, patch: Record<string, unknown> = {}) {
  return {
    id: requestId,
    source_kind: "task",
    source_id: "1",
    source_href: "/tasks/1",
    operation: "create_document_draft",
    state: "pending",
    instruction,
    result_href: null,
    wake_state: "reserved",
    created_at: "2026-11-07T00:00:00.000Z",
    expires_at: "2099-01-01T00:00:00.000Z",
    connection_id: "22222222-2222-4222-8222-222222222222",
    ...patch,
  }
}


function json(body: unknown) {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })
}

function authorization(init?: RequestInit): string {
  return new Headers(init?.headers).get("authorization") ?? ""
}

function sessionFor(owner: "a" | "b") {
  return {
    access_token: owner === "a" ? "token-a" : "token-b",
    user: { id: owner === "a" ? "owner-a" : "owner-b" },
    email: owner === "a" ? "qa-a@example.com" : "qa-b@example.com",
  }
}

async function mount(element: unknown, { referenceDocuments = undefined as Record<string, unknown>[] | undefined, conversations = false, deadlineGuidance = undefined as { min_due_at: string; recommended_due_at: string; max_due_at: string } | undefined, holdThreadA = false, threadError = false, threadRows = undefined as Record<string, unknown>[] | undefined, holdSave = false, holdCancel = false, holdOwnerA = false, rejectBinding = false, pendingElsewhere = "", revealHistoryOnSave = false, assigneesAvailable = true, previewStatus = 200, previewBytes = 0, previewConnections = undefined as Record<string, unknown>[] | undefined, savedWake = "reserved", overviewStatus = 200, saveError = undefined as { status: number; code: string; message: string; details?: unknown } | undefined, overnight = undefined as Record<string, unknown> | undefined } = {}) {
  win.sessionStorage.clear()
  const calls: { path: string; search: string; auth: string; method: string; body: string }[] = []
  const held: Array<() => void> = []
  const heldCancels: Array<() => void> = []
  const heldSaves: Array<() => void> = []
  let current = sessionFor("a")
  const listeners = new Set<(event: string, session: { user: { id: string } }) => void>()
  globalThis.__botOwner = {
    client: {
      auth: {
        onAuthStateChange: (callback: (event: string, session: { user: { id: string } }) => void) => {
          listeners.add(callback)
          return { data: { subscription: { unsubscribe: () => listeners.delete(callback) } } }
        },
        getUser: async () => ({ data: { user: { id: current.user.id, email: current.email } }, error: null }),
        getSession: async () => ({ data: { session: { access_token: current.access_token, user: { id: current.user.id } } } }),
      },
    },
  }
  globalThis.fetch = async (url: string, init?: RequestInit) => {
    const parsed = new URL(String(url))
    const path = parsed.pathname
    const auth = authorization(init)
    const method = init?.method ?? "GET"
    calls.push({ path, search: parsed.search, auth, method, body: typeof init?.body === "string" ? init.body : "" })
    if (path === "/api/v1/calendar") return json({ lists: [], events: [], connections: [] })
    if ((path === "/api/v1/tasks" || path === "/api/v1/documents") && method === "GET") {
      const owner = auth.includes("token-b") ? "b" : "a"
      const rows = [{ id: "1", title: owner === "a" ? "Aの候補" : "Bの候補" }, { id: "2", title: "二つ目の候補" }]
      const kind = parsed.searchParams.get("document_kind")
      const query = parsed.searchParams.get("q") ?? ""
      const documents = referenceDocuments
        ?.filter(doc => !kind || (doc.document_kind ?? "knowledge") === kind)
        .filter(doc => String(doc.title).includes(query))
        .slice(0, Number(parsed.searchParams.get("limit") ?? 20))
      const body = path.endsWith("tasks") ? { tasks: rows } : { documents: documents ?? rows }
      if (owner === "a" && holdOwnerA) return new Promise(resolve => held.push(() => resolve(json(body))))
      return json(body)
    }
    if (path === "/api/v1/bot/passkeys") return json({ bootstrapped: false, keys: [], can_add: true, recovery_available: false })
    if (path === "/api/v1/bot/connections") return json({ connections: globalThis.__botConnections ?? [], truncated: false })
    if (path === "/api/v1/bot/requests/preview") {
      if (previewStatus !== 200) return new Response(JSON.stringify({ error: { code: "unavailable", message: "preview unavailable" } }), { status: previewStatus, headers: { "content-type": "application/json" } })
      const owner = auth.includes("token-b") ? "b" : "a"
      const body = {
        version: "1:2026-01-01T00:00:00.000000Z",
        ...(conversations ? { request_options: { enabled: true, max_due_at: new Date(Date.now() + 7 * 86400000).toISOString(), ...deadlineGuidance } } : {}),
        ...(overnight ? { overnight } : {}),
        title_preview: owner === "b" ? "Bの対象" : "Aの対象",
        attachment_bytes: previewBytes,
        attachment_limit: 16384,
        status: "pending",
        connections: previewConnections ?? [{ id: "22222222-2222-4222-8222-222222222222", client_name: "QA", redirect_host: "client.example", can_draft: true, can_status: false, can_wake: globalThis.__botAssignees?.find(a => a.connection_id === "22222222-2222-4222-8222-222222222222")?.can_wake ?? false }],
        ...(assigneesAvailable ? { assignees: globalThis.__botAssignees ?? [{ slot: "muse", label: "Muse", connection_id: "22222222-2222-4222-8222-222222222222", client_name: "QA", redirect_host: "client.example", can_draft: previewConnections?.[0]?.can_draft ?? true, can_status: false, can_wake: false }] } : {}),
      }
      if (owner === "a" && holdOwnerA) return new Promise(resolve => held.push(() => resolve(json(body))))
      return json(body)
    }
    if (path === "/api/v1/bot/requests" && parsed.searchParams.has("conversation_id")) {
      if (threadError) return new Response(JSON.stringify({ error: { code: "unavailable", message: "fixture unavailable" } }), { status: 503, headers: { "content-type": "application/json" } })
      if (holdThreadA && auth.includes("token-a")) return new Promise(resolve => held.push(() => resolve(json({ requests: threadRows ?? [], truncated: false }))))
      return json({ requests: threadRows ?? [], truncated: false })
    }
    if (path === "/api/v1/bot/requests" && method === "GET") {
      if (!parsed.searchParams.has("source_kind")) {
        if (overviewStatus !== 200) return Response.json({ error: { code: overviewStatus === 404 ? "not_found" : "unavailable", message: "fixture error" } }, { status: overviewStatus })
        const page = globalThis.__botOverview ?? { requests: [], truncated: false }
        if (!auth.includes("token-b") && holdOwnerA) return new Promise(resolve => held.push(() => resolve(json(page))))
        return json(page)
      }
      const instruction = auth.includes("token-b") ? "Bの依頼文" : "Aの依頼文"
      const sourceKind = parsed.searchParams.get("source_kind")
      const matches = (sourceKind === "task" || sourceKind === "document" && revealHistoryOnSave) && ["1", "2"].includes(parsed.searchParams.get("source_id") ?? "") && !(revealHistoryOnSave && !globalThis.__botHistoryReady)
      const body = { requests: matches ? [item(instruction, { source_kind: sourceKind, source_href: `/${sourceKind}s/${parsed.searchParams.get("source_id")}`, ...globalThis.__botHistoryPatch ?? {} })] : [], truncated: false }
      if (!auth.includes("token-b") && holdOwnerA) return new Promise(resolve => held.push(() => resolve(json(body))))
      return json(body)
    }
    if (path === "/api/v1/bot/requests" && method === "POST") {
      if (saveError) return new Response(JSON.stringify({ error: { code: saveError.code, message: saveError.message, details: saveError.details } }), { status: saveError.status, headers: { "content-type": "application/json" } })
      if (pendingElsewhere) return new Response(JSON.stringify({ error: { code: "pending_request_exists", message: "この接続には未処理の依頼があります。", details: { source_href: pendingElsewhere } } }), { status: 409, headers: { "content-type": "application/json" } })
      globalThis.__botHistoryReady = true
      const result = { request: { id: requestId, state: "pending", source_href: "/tasks/1", result_href: null }, wake: savedWake, replayed: false }
      return holdSave ? new Promise(resolve => heldSaves.push(() => resolve(json(result)))) : json(result)
    }
    if (path === "/api/v1/bot/requests/assignees" && method === "PUT") {
      if (rejectBinding) return new Response(JSON.stringify({ error: { code: "assignee_pending", message: "未処理の依頼があるため接続を変えられません。" } }), { status: 409, headers: { "content-type": "application/json" } })
      const body = JSON.parse(String(init?.body ?? "{}"))
      if (Array.isArray(globalThis.__botAssignees)) {
        globalThis.__botAssignees = globalThis.__botAssignees.map((item: { slot: string }) => item.slot === body.slot ? {
          ...item,
          connection_id: body.connection_id,
          connection_stale: false,
          client_name: "QA",
          redirect_host: "client.example",
          can_draft: true,
          can_status: false,
          can_wake: false,
        } : item)
      }
      return json({ route: body })
    }
    if (path.endsWith("/cancel") && holdCancel) return new Promise(resolve => heldCancels.push(() => resolve(new Response(JSON.stringify({ error: { code: "cancel_conflict", message: "取消しを確認できませんでした。状態を再確認してください。" } }), { status: 409, headers: { "content-type": "application/json" } }))))
    if (path.endsWith("/cancel")) return json({ request: { id: requestId, state: "cancelled", source_href: "/tasks/1", result_href: null }, wake: "skipped" })
    if (path.endsWith("/wake")) return json({ wake: "accepted" })
    return json({})
  }
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  await act(async () => root.render(element))
  return {
    calls,
    container,
    setPreviewStatus: (status: number) => { previewStatus = status },
    render: async (element: unknown) => { await act(async () => root.render(element)) },
    releaseSave: async () => { await act(async () => { for (const resolve of heldSaves.splice(0)) resolve() }) },
    releaseCancel: async () => { await act(async () => { for (const resolve of heldCancels.splice(0)) resolve() }) },
    releaseA: async () => { const pending = held.splice(0); await act(async () => { for (const resolve of pending) resolve() }) },
    switchToB: async () => {
      current = sessionFor("b")
      await act(async () => { for (const callback of listeners) callback("SIGNED_IN", { user: { id: current.user.id } }) })
    },
    click: async (label: string) => {
      const button = [...container.querySelectorAll("button")].find(node => node.textContent === label)
      assert.ok(button, `missing button: ${label}`)
      await act(async () => button.click())
    },
    close: async () => { await act(async () => root.unmount()); container.remove() },
  }
}

function assigneeEntry(t: TestContext, patch: Record<string, unknown> = {}) {
  const previous = process.env.NEXT_PUBLIC_BOT_REQUEST_ASSIGNEES_ENABLED
  process.env.NEXT_PUBLIC_BOT_REQUEST_ASSIGNEES_ENABLED = "true"
  globalThis.__botAssignees = [{ slot: "muse", label: "Muse", connection_id: "22222222-2222-4222-8222-222222222222", client_name: "調査用Muse", redirect_host: "private-host.example", can_draft: true, can_status: false, can_wake: false, ...patch }]
  t.after(() => {
    delete globalThis.__botAssignees
    if (previous === undefined) delete process.env.NEXT_PUBLIC_BOT_REQUEST_ASSIGNEES_ENABLED
    else process.env.NEXT_PUBLIC_BOT_REQUEST_ASSIGNEES_ENABLED = previous
  })
}


async function enterInstruction(container: HTMLElement, text = "確認用の下書きを作る") {
  const area = container.querySelector("textarea")!
  await act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value")?.set?.call(area, text)
    area.dispatchEvent(new win.Event("input", { bubbles: true }))
  })
}


function dock(owner = "owner-a", nested = false) {
  return createElement(BotRequestDockProvider, { owner }, createElement(CreateFab), nested ? createElement(TaskDetailDialog, { presentation: "modal", onClose: () => { globalThis.__dockTaskClosed = true } }, createElement("input", { "aria-label": "Taskの入力" })) : null)
}
async function openDock(ui) {
  const button = ui.container.querySelector<HTMLButtonElement>('button[aria-label="マスコットメニュー"]')
  assert.ok(button)
  await act(async () => button.click())
  const action = ui.container.querySelector<HTMLButtonElement>('[role="menuitem"]')
  assert.equal(action?.textContent, "Botに頼む")
  await act(async () => action!.click())
}
async function waitCandidates() { await act(async () => new Promise(resolve => setTimeout(resolve, 300))) }

test("choose a target before writing a request, preserving text across target changes", async t => {
  assigneeEntry(t)
  const ui = await mount(dock())
  try {
    await openDock(ui)
    assert.equal(Boolean(ui.container.querySelector("textarea")), false, "pick a Task or Document before writing the request")
    await waitCandidates()
    const select = ui.container.querySelectorAll("select")[1]
    await act(async () => { select.value = "1"; select.dispatchEvent(new win.Event("change", { bubbles: true })) })
    const area = ui.container.querySelector("textarea")!
    assert.ok(area)
    assert.ok(ui.container.querySelector("fieldset")!.compareDocumentPosition(area) & win.Node.DOCUMENT_POSITION_FOLLOWING)
    await enterInstruction(ui.container, "資料を調べて要点をまとめて")
    assert.equal(ui.container.querySelectorAll("textarea").length, 1)
    assert.equal(area.value, "資料を調べて要点をまとめて")
    await ui.click("対象を変更")
    const kind = ui.container.querySelector("select")!
    await act(async () => { kind.value = "document"; kind.dispatchEvent(new win.Event("change", { bubbles: true })) })
    assert.equal(Boolean(ui.container.querySelector("textarea")), false)
    await waitCandidates()
    const documentPicker = ui.container.querySelectorAll("select")[1]
    await act(async () => { documentPicker.value = "1"; documentPicker.dispatchEvent(new win.Event("change", { bubbles: true })) })
    assert.equal(ui.container.querySelector("textarea")?.value, "資料を調べて要点をまとめて")
    assert.equal(ui.calls.some(call => call.method === "POST"), false)
  } finally { await ui.close() }
})

test("toolbar context recognizes private Task/Document details, not create/edit or invalid IDs", () => {
  assert.deepEqual(botRequestSourceFromLocation("/projects/8", "?task=12"), { kind: "task", id: "12", label: "表示中のタスク" })
  assert.equal(botRequestSourceFromLocation("/documents/13", "")?.kind, "document")
  assert.deepEqual(botRequestSourceFromLocation("/projects/8", "?view=documents&document=4&doc=13"), { kind: "document", id: "13", label: "表示中のドキュメント" })
  assert.equal(botRequestSourceFromLocation("/tasks/12", "")?.id, "12")
  for (const path of ["/tasks/new", "/tasks/12/edit", "/documents/new", "/tasks/0", "/tasks/9223372036854775808", "/p/12"]) assert.equal(botRequestSourceFromLocation(path, ""), null)
  assert.equal(botRequestKeepsTaskOpen("/tasks/12", false), true)
  assert.equal(botRequestKeepsTaskOpen("/tasks/12/", false), true)
  assert.equal(botRequestKeepsTaskOpen("/dashboard", true), true)
  for (const path of ["/tasks/new", "/tasks/12/edit", "/documents/13", "/dashboard"]) assert.equal(botRequestKeepsTaskOpen(path, false), false)
})

test("toolbar opens the composer directly for the visible Task without a Task details hop", async t => {
  assigneeEntry(t)
  globalThis.__dockLocation = { pathname: "/projects/8", search: "?task=1" }
  t.after(() => { delete globalThis.__dockLocation })
  const ui = await mount(dock())
  try {
    assert.equal(ui.calls.length, 0)
    await openDock(ui)
    assert.equal(ui.container.querySelectorAll('[role="dialog"]').length, 1)
    assert.equal(ui.container.querySelector('[role="dialog"]')?.getAttribute("aria-label"), "Botに依頼")
    assert.ok(ui.container.querySelector("textarea"))
    assert.match(ui.container.textContent ?? "", /Aの対象/)
    assert.equal(ui.calls.some(c => c.method !== "GET"), false)
    assert.equal(Boolean(ui.container.querySelector('select[name="assignee_connection"]')), false)
  } finally { await ui.close() }
})

test("toolbar can choose a Task from Home and retains text across closing and reopening", async t => {
  assigneeEntry(t)
  const ui = await mount(dock())
  try {
    await openDock(ui)
    assert.equal(Boolean(ui.container.querySelector("textarea")), false)
    await waitCandidates()
    const picker = [...ui.container.querySelectorAll("select")].find(s => s.closest("label")?.textContent?.startsWith("対象を選ぶ"))!
    await act(async () => { picker.value = "1"; picker.dispatchEvent(new win.Event("change", { bubbles: true })) })
    await enterInstruction(ui.container, "閉じても残す依頼文")
    await act(async () => ui.container.querySelector<HTMLButtonElement>('button[aria-label="閉じる"]')!.click())
    assert.equal(ui.container.querySelector('[role="dialog"]'), null)
    globalThis.__dockLocation = { pathname: "/tasks/2", search: "" }
    await openDock(ui)
    assert.equal(ui.container.querySelector("textarea")?.value, "閉じても残す依頼文")
    assert.match(ui.container.textContent ?? "", /Aの対象/)
    assert.equal(ui.calls.some(c => c.method !== "GET"), false)
  } finally { delete globalThis.__dockLocation; await ui.close() }
})

test("toolbar locks target changes and closing during a request save", async t => {
  assigneeEntry(t)
  globalThis.__dockLocation = { pathname: "/tasks/1", search: "" }
  const ui = await mount(dock(), { holdSave: true })
  try {
    await openDock(ui)
    await enterInstruction(ui.container)
    await ui.click("この内容でBotに依頼する")
    assert.equal(ui.container.querySelector("fieldset")?.disabled, true)
    assert.equal([...ui.container.querySelectorAll("button")].find(b => b.textContent === "クリア")?.disabled, true)
    assert.equal([...ui.container.querySelectorAll("button")].find(b => b.textContent === "キャンセル")?.disabled, true)
    assert.equal(ui.container.querySelector<HTMLButtonElement>('button[aria-label="閉じる"]')?.disabled, true)
    await act(async () => document.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true })))
    assert.ok(ui.container.querySelector('[role="dialog"]'))
    await ui.releaseSave()
    assert.match(ui.container.textContent ?? "", /依頼を保存しました/)
    assert.equal(ui.calls.filter(c => c.method === "POST").length, 1)
  } finally { delete globalThis.__dockLocation; await ui.releaseSave(); await ui.close() }
})

test("toolbar owner change drops drafts and ignores old candidate responses", async t => {
  assigneeEntry(t)
  const ui = await mount(dock(), { holdOwnerA: true })
  try {
    await openDock(ui)
    await waitCandidates()
    await ui.switchToB()
    await ui.render(dock("owner-b"))
    await ui.releaseA()
    assert.equal(ui.container.querySelector('[role="dialog"]'), null)
    await openDock(ui)
    await waitCandidates()
    assert.match(ui.container.textContent ?? "", /Bの候補/)
    assert.doesNotMatch(ui.container.textContent ?? "", /Aの候補/)
  } finally { await ui.releaseA(); await ui.close() }
})

test("toolbar Escape closes only the front Bot dialog over a Task dialog", async t => {
  assigneeEntry(t)
  globalThis.__dockLocation = { pathname: "/tasks/1", search: "" }
  globalThis.__dockTaskClosed = false
  const ui = await mount(dock("owner-a", true))
  try {
    await openDock(ui)
    assert.equal(ui.container.querySelectorAll('[role="dialog"]').length, 2)
    await act(async () => document.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })))
    assert.equal(globalThis.__dockTaskClosed, false)
    assert.equal(ui.container.querySelectorAll('[role="dialog"]').length, 1)
  } finally { delete globalThis.__dockLocation; delete globalThis.__dockTaskClosed; await ui.close() }
})


test("toolbar reopens a failed request with its text and the same operation ID", async t => {
  assigneeEntry(t)
  globalThis.__dockLocation = { pathname: "/tasks/1", search: "" }
  const ui = await mount(dock(), { saveError: { status: 503, code: "unavailable", message: "保存できませんでした" } })
  try {
    await openDock(ui)
    await enterInstruction(ui.container, "失敗しても残す依頼")
    await ui.click("この内容でBotに依頼する")
    assert.match(ui.container.textContent ?? "", /保存できませんでした/)
    await act(async () => ui.container.querySelector<HTMLButtonElement>('button[aria-label="閉じる"]')!.click())
    await openDock(ui)
    assert.equal(ui.container.querySelector("textarea")?.value, "失敗しても残す依頼")
    await ui.click("この内容でBotに依頼する")
    const posts = ui.calls.filter(c => c.path === "/api/v1/bot/requests" && c.method === "POST")
    assert.equal(posts.length, 2)
    assert.equal(JSON.parse(posts[0].body).client_operation_id, JSON.parse(posts[1].body).client_operation_id)
  } finally { delete globalThis.__dockLocation; await ui.close() }
})

test("toolbar starts with the visible Document as context", async t => {
  assigneeEntry(t)
  globalThis.__dockLocation = { pathname: "/documents/1", search: "" }
  const ui = await mount(dock())
  try {
    await openDock(ui)
    await waitCandidates()
    assert.match(ui.container.textContent ?? "", /Aの対象/)
    assert.ok(ui.calls.some(c => c.path === "/api/v1/documents"))
    assert.equal(ui.calls.some(c => c.path === "/api/v1/tasks"), false)
    assert.ok(ui.calls.some(c => c.path.endsWith("/preview") && new URLSearchParams(c.search).get("source_kind") === "document"))
  } finally { delete globalThis.__dockLocation; await ui.close() }
})

test("toolbar stays hidden without the UI flag or an authenticated owner", async t => {
  assigneeEntry(t)
  const previous = process.env.NEXT_PUBLIC_BOT_REQUESTS_UI_ENABLED
  for (const owner of [null, "owner-a"]) {
    process.env.NEXT_PUBLIC_BOT_REQUESTS_UI_ENABLED = owner ? "false" : "true"
    const ui = await mount(dock(owner))
    try {
      assert.equal(ui.container.querySelector('button[aria-label="マスコットメニュー"]'), null)
      assert.equal(ui.calls.length, 0)
    } finally { await ui.close() }
  }
  process.env.NEXT_PUBLIC_BOT_REQUESTS_UI_ENABLED = previous
})


test("opening a result on a direct Task URL keeps the page via a separate tab", async t => {
  assigneeEntry(t)
  globalThis.__dockLocation = { pathname: "/tasks/1", search: "" }
  globalThis.__botHistoryPatch = { state: "completed", result_href: "/documents/99" }
  const previousUrl = String(win.location.href)
  win.location.href = "https://app.example/tasks/1"
  globalThis.__botOverview = { requests: [item("Aの依頼文", globalThis.__botHistoryPatch)], truncated: false }
  t.after(() => { delete globalThis.__botOverview })
  const ui = await mount(dock())
  try {
    await openDock(ui)
    await ui.click("履歴一覧")
    const row = [...ui.container.querySelectorAll("button")].find(b => b.textContent.includes("依頼・返信を見る"))!
    await act(async () => row.click())
    const link = [...ui.container.querySelectorAll("a")].find(a => a.textContent === "結果を開く")
    assert.equal(link?.target, "_blank")
    assert.match(link?.rel ?? "", /noopener/)
    assert.equal(ui.container.querySelectorAll('[role="dialog"][aria-label="タスク詳細"]').length, 0)
    assert.match(ui.container.textContent ?? "", /別タブで開き、編集中の画面を残します/)
    await act(async () => link?.click())
    assert.equal(globalThis.__dockDestination, undefined)
  } finally {
    win.location.href = previousUrl
    delete globalThis.__dockLocation
    delete globalThis.__botHistoryPatch
    await ui.close()
  }
})

test("opening a result over a Task keeps its editor in place via a separate tab", async t => {
  assigneeEntry(t)
  globalThis.__dockLocation = { pathname: "/tasks/1", search: "" }
  globalThis.__botHistoryPatch = { state: "completed", result_href: "/documents/99" }
  globalThis.__botOverview = { requests: [item("Aの依頼文", globalThis.__botHistoryPatch)], truncated: false }
  t.after(() => { delete globalThis.__botOverview })
  const ui = await mount(dock("owner-a", true))
  try {
    await openDock(ui)
    await ui.click("履歴一覧")
    const row = [...ui.container.querySelectorAll("button")].find(b => b.textContent.includes("依頼・返信を見る"))!
    await act(async () => row.click())
    const link = [...ui.container.querySelectorAll("a")].find(a => a.textContent === "結果を開く")
    assert.equal(link?.target, "_blank")
    assert.match(link?.rel ?? "", /noopener/)
    assert.equal(ui.container.querySelectorAll('[role="dialog"]').length, 2)
  } finally { delete globalThis.__dockLocation; delete globalThis.__botHistoryPatch; await ui.close() }
})


test("the global mascot menu opens Bot requests and preserves memo actions", async t => {
  assigneeEntry(t)
  const ui = await mount(createElement(BotRequestDockProvider, { owner: "owner-a" }, createElement(CreateFab)))
  try {
    const trigger = ui.container.querySelector<HTMLButtonElement>('button[aria-label="マスコットメニュー"]')!
    assert.ok(trigger)
    await act(async () => trigger.click())
    assert.deepEqual([...ui.container.querySelectorAll('[role="menuitem"]')].map(item => item.textContent), ["Botに頼む", "メモ", "予定を作成"])
    await ui.click("Botに頼む")
    assert.ok(ui.container.querySelector('[role="dialog"][aria-label="Botに依頼"]'))
    await act(async () => ui.container.querySelector<HTMLButtonElement>('button[aria-label="閉じる"]')!.click())
    assert.equal(document.activeElement, trigger)
    await act(async () => trigger.click())
    await ui.click("メモ")
    assert.equal(globalThis.__dockMemoOpened, true)
  } finally { delete globalThis.__dockMemoOpened; await ui.close() }
})

test("Task details have no extra mascot in their header", async t => {
  assigneeEntry(t)
  const ui = await mount(createElement(BotRequestDockProvider, { owner: "owner-a" }, createElement(TaskDetailDialog, { presentation: "modal", onClose: () => {} }, "Task本文")))
  try {
    const header = ui.container.querySelector("header")!
    assert.equal(header.querySelectorAll("img").length, 0)
    assert.equal(header.querySelectorAll("button").length, 1)
    assert.equal(header.querySelector("button")?.getAttribute("aria-label"), "閉じる")
  } finally { await ui.close() }
})


async function selectMode(ui, mode: string) {
  const radio = ui.container.querySelector(`input[type="radio"][value="${mode}"]`)!
  await act(async () => radio.click())
}
async function enterDeadline(ui, value: string) {
  const input = ui.container.querySelector('input[type="datetime-local"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")?.set?.call(input, value)
    input.dispatchEvent(new win.Event("input", { bubbles: true }))
  })
}
function setupConversation(t: TestContext, patch = {}) {
  const previousLocation = String(win.location.href)
  win.location.href = "https://app.example/tasks/1"
  t.after(() => { win.location.href = previousLocation })
  assigneeEntry(t, { can_wake: true })
  globalThis.__dockLocation = { pathname: "/tasks/1", search: "" }
  globalThis.__botHistoryPatch = { conversation_id: requestId, state: "completed", ...patch }
  globalThis.__botOverview = { requests: [item("Aの依頼文", globalThis.__botHistoryPatch)], truncated: false }
  t.after(() => { delete globalThis.__dockLocation; delete globalThis.__botHistoryPatch; delete globalThis.__botOverview })
}

test("deadline mode sends the local completion date as an offset-normalized instant", async t => {
  setupConversation(t)
  const ui = await mount(dock(), { conversations: true })
  try {
    await openDock(ui)
    await enterInstruction(ui.container)
    assert.equal(ui.container.querySelector('input[value="deadline"]')?.checked, true)
    const future = new Date(Date.now() + 86400000)
    const value = `${future.getFullYear()}-${String(future.getMonth()+1).padStart(2,"0")}-${String(future.getDate()).padStart(2,"0")}T12:30`
    await enterDeadline(ui, value)
    await ui.click("この内容でBotに依頼する")
    const body = JSON.parse(ui.calls.find(c => c.path === "/api/v1/bot/requests" && c.method === "POST")!.body)
    assert.equal(body.request_mode, "deadline")
    assert.equal(body.due_at, new Date(value).toISOString())
    assert.equal(body.reply_to_request_id, undefined)
    assert.equal(body.include_source_text, true)
  } finally { await ui.close() }
})

test("immediate mode stays hidden without notification support", async t => {
  setupConversation(t)
  globalThis.__botAssignees[0].can_wake = false
  const ui = await mount(dock(), { conversations: true })
  try {
    await openDock(ui)
    assert.equal(ui.container.querySelector('input[value="immediate"]'), null)
    assert.equal(ui.container.querySelector('input[value="deadline"]')?.checked, true)
    assert.doesNotMatch(ui.container.textContent ?? "", /今すぐ質問する/)
    assert.equal(ui.calls.some(c => c.method === "POST"), false)
  } finally { await ui.close() }
})

test("immediate mode saves once, reports notification outcome, and preserves mode on a failed retry", async t => {
  setupConversation(t)
  const ui = await mount(dock(), { conversations: true, saveError: { status: 503, code: "unavailable", message: "保存できませんでした" } })
  try {
    await openDock(ui)
    await enterInstruction(ui.container)
    await selectMode(ui, "immediate")
    await ui.click("この内容でBotに依頼する")
    await act(async () => ui.container.querySelector('button[aria-label="閉じる"]').click())
    await openDock(ui)
    assert.equal(ui.container.querySelector('input[value="immediate"]')?.checked, true)
    await ui.click("この内容でBotに依頼する")
    const posts = ui.calls.filter(c => c.path === "/api/v1/bot/requests" && c.method === "POST").map(c => JSON.parse(c.body))
    assert.equal(posts.length, 2)
    assert.deepEqual(posts[0], posts[1])
    assert.equal(posts[0].request_mode, "immediate")
    assert.equal(posts[0].due_at, undefined)
  } finally { await ui.close() }
})

test("conversation history shows request and reply with one follow-up parent ID", async t => {
  setupConversation(t)
  const childId = "44444444-4444-4444-8444-444444444444"
  const ui = await mount(dock(), { conversations: true, threadRows: [item("最初の依頼", { conversation_id: requestId, state: "completed", result_available: true, result_title: "調査結果", result_text: "検証した返信本文", result_href: "/documents/99" }), item("追加確認", { id: childId, conversation_id: requestId, reply_to_request_id: requestId, state: "completed", result_available: false })] })
  try {
    await openDock(ui)
    await ui.click("履歴一覧")
    {
      const card = [...ui.container.querySelectorAll('button[aria-expanded="false"]')].find(b => b.textContent.includes("依頼・返信を見る"))!
      assert.ok(card)
      await act(async () => card.click())
    }
    assert.match(ui.container.textContent ?? "", /最初の依頼/)
    assert.match(ui.container.textContent ?? "", /検証した返信本文/)
    assert.match(ui.container.textContent ?? "", /削除されたか/)
    const result = [...ui.container.querySelectorAll("a")].find(a => a.textContent === "結果を開く")!
    assert.equal(result.target, "_blank")
    await ui.click("続けて依頼する")
    const areas = ui.container.querySelectorAll("textarea")
    const reply = areas[areas.length - 1]
    await act(async () => {
      Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value")?.set?.call(reply, "この結果を詳しく")
      reply.dispatchEvent(new win.Event("input", { bubbles: true }))
    })
    const radios = ui.container.querySelectorAll('input[value="immediate"]')
    await act(async () => radios[radios.length - 1].click())
    const save = [...ui.container.querySelectorAll("button")].filter(b => b.textContent === "この内容でBotに依頼する").at(-1)!
    await act(async () => save.click())
    const body = JSON.parse(ui.calls.find(c => c.path === "/api/v1/bot/requests" && c.method === "POST")!.body)
    assert.equal(body.reply_to_request_id, childId)
    assert.equal(body.request_mode, "immediate")
    assert.equal(body.instruction, "この結果を詳しく")
    assert.equal(body.connection_id, "22222222-2222-4222-8222-222222222222")
    assert.ok(ui.calls.some(c => c.path === "/api/v1/bot/requests" && new URLSearchParams(c.search).get("conversation_id") === requestId))
  } finally { await ui.close() }
})

for (const routeState of ["configured", "unconfigured", "stale"] as const) test(`a follow-up uses the completed request's Bot without changing the shared route (${routeState})`, async t => {
  setupConversation(t)
  const parent = "22222222-2222-4222-8222-222222222222"
  const other = "66666666-6666-4666-8666-666666666666"
  const configured = routeState === "configured"
  const route = { slot: "muse", label: "Muse", connection_id: configured ? parent : null, connection_stale: routeState === "stale", client_name: configured ? "親のBot" : null, redirect_host: configured ? "a.example" : null, can_draft: configured, can_status: false, can_wake: configured }
  globalThis.__botAssignees = [route]
  const ui = await mount(dock(), {
    conversations: true,
    previewConnections: [
      { id: parent, client_name: "親のBot", redirect_host: "a.example", can_draft: true, can_status: false, can_wake: true },
      { id: other, client_name: "別のBot", redirect_host: "b.example", can_draft: true, can_status: false, can_wake: true },
    ],
    threadRows: [item("完了した依頼", { conversation_id: requestId, state: "completed", connection_id: parent, result_available: false })],
  })
  const preference = JSON.stringify({ connectionId: other, routeId: route.connection_id })
  win.sessionStorage.setItem("renote:bot-request-choice:owner-a", preference)
  try {
    await openDock(ui)
    await ui.click("履歴一覧")
    const card = [...ui.container.querySelectorAll("button")].find(b => b.textContent.includes("依頼・返信を見る"))!
    await act(async () => card.click())
    await ui.click("続けて依頼する")
    const reply = [...ui.container.querySelectorAll("h4")].find(node => node.textContent === "続けて依頼する")!.parentElement!
    assert.match(reply.textContent ?? "", /親のBot/)
    assert.match(reply.textContent ?? "", /続けて依頼する先は、この履歴のBotです/)
    assert.equal(reply.querySelector('select[aria-label="担当エージェント"]'), null)
    const area = [...reply.querySelectorAll("textarea")].at(-1)!
    await act(async () => {
      Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value")?.set?.call(area, "同じBotに続ける")
      area.dispatchEvent(new win.Event("input", { bubbles: true }))
    })
    const radio = [...reply.querySelectorAll('input[value="immediate"]')].at(-1)!
    await act(async () => radio.click())
    const save = [...reply.querySelectorAll("button")].find(b => b.textContent === "この内容でBotに依頼する")!
    await act(async () => save.click())
    const posts = ui.calls.filter(c => c.path === "/api/v1/bot/requests" && c.method === "POST")
    assert.equal(posts.length, 1)
    const body = JSON.parse(posts[0].body)
    assert.equal(body.connection_id, parent)
    assert.equal(body.reply_to_request_id, requestId)
    assert.equal(win.sessionStorage.getItem("renote:bot-request-choice:owner-a"), preference)
    assert.equal(ui.calls.some(c => c.method === "PUT"), false)
    assert.deepEqual(globalThis.__botAssignees, [route])
  } finally { await ui.close() }
})

test("a follow-up does not switch Bots when the original connection is no longer usable", async t => {
  setupConversation(t)
  const other = "66666666-6666-4666-8666-666666666666"
  globalThis.__botAssignees = [{ slot: "muse", label: "Muse", connection_id: other, client_name: "記憶した接続", redirect_host: "b.example", can_draft: true, can_status: false, can_wake: true }]
  const ui = await mount(dock(), {
    conversations: true,
    previewConnections: [
      { id: other, client_name: "記憶した接続", redirect_host: "b.example", can_draft: true, can_status: false, can_wake: true },
      { id: "88888888-8888-4888-8888-888888888888", client_name: "もう一つの接続", redirect_host: "c.example", can_draft: true, can_status: false, can_wake: true },
    ],
    threadRows: [item("完了した依頼", { conversation_id: requestId, state: "completed", connection_id: "77777777-7777-4777-8777-777777777777", result_available: false })],
  })
  win.sessionStorage.setItem("renote:bot-request-choice:owner-a", JSON.stringify({ connectionId: other, routeId: other }))
  try {
    await openDock(ui)
    await ui.click("履歴一覧")
    const card = [...ui.container.querySelectorAll("button")].find(b => b.textContent.includes("依頼・返信を見る"))!
    await act(async () => card.click())
    await ui.click("続けて依頼する")
    const reply = [...ui.container.querySelectorAll("h4")].find(node => node.textContent === "続けて依頼する")!.parentElement!
    assert.match(reply.textContent ?? "", /この依頼先の接続は使えません/)
    assert.match(reply.textContent ?? "", /新しい依頼を保存してください/)
    assert.doesNotMatch(reply.textContent ?? "", /記憶した接続|もう一つの接続/)
    assert.equal(reply.querySelector('select[aria-label="担当エージェント"]'), null)
    const save = [...reply.querySelectorAll("button")].find(b => b.textContent === "この内容でBotに依頼する")!
    assert.equal(save.disabled, true)
    await act(async () => save.click())
    assert.equal(ui.calls.some(c => c.method === "POST"), false)
  } finally { await ui.close() }
})

for (const source of ["task", "document"]) test(`reopening a ${source} conversation hides a moved, closed or protected draft while preserving the request`, async t => {
  setupConversation(t)
  const turn = item("元の依頼", { conversation_id: requestId, source_kind: source, source_href: `/${source}s/1`, state: "completed", result_available: true,
    result_title: "元の題名", result_text: "元の本文", result_href: "/documents/99" })
  const ui = await mount(dock(), { conversations: true, holdThreadA: true, threadRows: [turn] })
  const open = async () => {
    const card = [...ui.container.querySelectorAll("button")].find(b => b.textContent.includes("依頼・返信を見る"))!
    await act(async () => card.click())
  }
  const hidden = () => {
    assert.doesNotMatch(ui.container.textContent!, /元の題名|元の本文|別の本文|結果を開く/)
    assert.equal(ui.container.querySelector('a[href="/documents/99"]'), null)
  }
  try {
    await openDock(ui)
    await ui.click("履歴一覧")
    await open()
    await ui.releaseA()
    assert.match(ui.container.textContent!, /元の本文/)
    assert.ok(ui.container.querySelector('a[href="/documents/99"]'))
    for (const reason of ["下書きの移動", "依頼元の移動", "閉鎖", "保護"]) {
      await ui.click("履歴一覧に戻る")
      Object.assign(turn, { instruction: reason, result_available: false, result_href: null, result_text: "別の本文" })
      await open()
      hidden()
      await ui.releaseA()
      assert.ok(ui.container.textContent!.includes(reason))
      assert.match(ui.container.textContent!, /表示できません/)
      hidden()
    }
  } finally { await ui.releaseA(); await ui.close() }
})

test("conversation retrieval errors offer a retry and never submit a request", async t => {
  setupConversation(t)
  const ui = await mount(dock(), { conversations: true, threadError: true })
  try {
    await openDock(ui)
    await ui.click("履歴一覧")
    const card = [...ui.container.querySelectorAll("button")].find(b => b.textContent.includes("依頼・返信を見る"))!
    await act(async () => card.click())
    assert.match(ui.container.textContent ?? "", /履歴を取得できませんでした/)
    await ui.click("もう一度試す")
    assert.equal(ui.calls.filter(c => new URLSearchParams(c.search).has("conversation_id")).length, 2)
    assert.equal(ui.calls.some(c => c.method === "POST"), false)
  } finally { await ui.close() }
})


test("late conversation responses disappear when the account changes", async t => {
  setupConversation(t)
  const ui = await mount(dock(), { conversations: true, holdThreadA: true, threadRows: [item("Aだけの会話", { conversation_id: requestId, state: "completed", result_text: "Aだけの返信" })] })
  try {
    await openDock(ui)
    await ui.click("履歴一覧")
    const card = [...ui.container.querySelectorAll("button")].find(b => b.textContent.includes("依頼・返信を見る"))!
    await act(async () => card.click())
    await ui.switchToB()
    await ui.render(dock("owner-b"))
    await ui.releaseA()
    assert.equal(ui.container.querySelector('[role="dialog"]'), null)
    assert.doesNotMatch(ui.container.textContent ?? "", /Aだけの会話|Aだけの返信/)
  } finally { await ui.releaseA(); await ui.close() }
})

test("a follow-up save locks its input, target changes, and dialog closing", async t => {
  setupConversation(t)
  const ui = await mount(dock(), { conversations: true, holdSave: true, threadRows: [item("完了した依頼", { conversation_id: requestId, state: "completed", result_available: false })] })
  try {
    await openDock(ui)
    await ui.click("履歴一覧")
    const card = [...ui.container.querySelectorAll("button")].find(b => b.textContent.includes("依頼・返信を見る"))!
    await act(async () => card.click())
    await ui.click("続けて依頼する")
    const reply = [...ui.container.querySelectorAll("textarea")].at(-1)!
    await act(async () => {
      Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value")?.set?.call(reply, "保存中の再依頼")
      reply.dispatchEvent(new win.Event("input", { bubbles: true }))
    })
    const immediate = [...ui.container.querySelectorAll('input[value="immediate"]')].at(-1)!
    await act(async () => immediate.click())
    const save = [...ui.container.querySelectorAll("button")].filter(b => b.textContent === "この内容でBotに依頼する").at(-1)!
    await act(async () => save.click())
    assert.equal(reply.disabled, true)
    assert.equal(ui.container.querySelector('button[aria-label="閉じる"]')?.disabled, true)
    const innerClose = [...ui.container.querySelectorAll("button")].find(b => b.textContent === "閉じる")!
    assert.equal(innerClose.disabled, true)
    assert.equal([...ui.container.querySelectorAll("fieldset")].filter(node => !node.closest("[hidden]")).every(node => node.disabled), true)
    assert.equal([...ui.container.querySelectorAll('button[aria-pressed]')].every(node => node.disabled), true)
    await ui.releaseSave()
    assert.equal(ui.calls.filter(c => c.path === "/api/v1/bot/requests" && c.method === "POST").length, 1)
  } finally { await ui.releaseSave(); await ui.close() }
})

test("an immediate notification failure keeps the saved request and offers an explicit resend", async t => {
  setupConversation(t, { state: "pending", request_mode: "immediate", wake_state: "rejected" })
  const ui = await mount(dock(), { conversations: true, threadRows: [item("保存済みの質問", { conversation_id: requestId, request_mode: "immediate" })] })
  try {
    await openDock(ui)
    await ui.click("履歴一覧")
    assert.match(ui.container.textContent ?? "", /起動を受け付けられませんでした。依頼は保存されたままです/)
    const card = [...ui.container.querySelectorAll("button")].find(b => b.textContent.includes("依頼・返信を見る"))!
    await act(async () => card.click())
    await ui.click("通知を再送する")
    assert.equal(ui.calls.filter(c => c.method === "POST" && c.path.endsWith("/wake")).length, 1)
    assert.equal(ui.calls.filter(c => c.method === "POST" && c.path === "/api/v1/bot/requests").length, 0)
  } finally { await ui.close() }
})

test("follow-up connection settings close the global dialog before navigating", async t => {
  setupConversation(t)
  win.location.href = "https://app.example/documents/1"
  globalThis.__dockLocation = { pathname: "/documents/1", search: "" }
  globalThis.__botAssignees[0].connection_id = null
  globalThis.__botHistoryReady = true
  delete globalThis.__dockDestination
  t.after(() => { delete globalThis.__botHistoryReady; delete globalThis.__dockDestination })
  const ui = await mount(dock(), { conversations: true, previewConnections: [], revealHistoryOnSave: true, threadRows: [item("完了済みの依頼", { source_kind: "document", source_href: "/documents/1", conversation_id: requestId, state: "completed", result_available: false })] })
  try {
    await openDock(ui)
    await ui.click("履歴一覧")
    const card = [...ui.container.querySelectorAll("button")].find(b => b.textContent.includes("依頼・返信を見る"))!
    await act(async () => card.click())
    await ui.click("続けて依頼する")
    const configure = [...ui.container.querySelectorAll("a")].filter(link => link.textContent === "接続設定").at(-1)!
    assert.ok(configure)
    assert.equal(configure.getAttribute("href"), "/settings/bots")
    await act(async () => configure.click())
    assert.equal(Boolean(ui.container.querySelector('[role="dialog"][aria-label="Botに依頼"]')), false)
  } finally { await ui.close() }
})

test("empty Bot choices in a Task dock open settings separately and preserve the Task editor", async t => {
  assigneeEntry(t)
  globalThis.__dockLocation = { pathname: "/tasks/1", search: "" }
  const previousUrl = String(win.location.href)
  win.location.href = "https://app.example/tasks/1"
  t.after(() => { win.location.href = previousUrl; delete globalThis.__dockLocation })
  const ui = await mount(dock("owner-a", true), { previewConnections: [] })
  try {
    await openDock(ui)
    const link = [...ui.container.querySelectorAll("a")].find(a => a.textContent === "接続設定")
    assert.ok(link)
    assert.ok(!ui.container.querySelector('select[aria-label="担当エージェント"]'))
    assert.ok(!ui.container.querySelector('button[aria-label="担当エージェントを選ぶ"]'))
    assert.equal(link.target, "_blank")
    assert.match(link.rel, /noopener/)
    await act(async () => link.click())
    assert.equal(Boolean(ui.container.querySelector('[role="dialog"][aria-label="Botに依頼"]')), false)
    assert.equal(Boolean(ui.container.querySelector('[role="dialog"][aria-label="タスク詳細"]')), true)
    assert.equal(globalThis.__dockDestination, undefined)
  } finally { await ui.close() }
})

test("the request design shows verified context, counts and clears the prompt", async t => {
  assigneeEntry(t)
  globalThis.__dockLocation = { pathname: "/tasks/1", search: "" }
  const ui = await mount(dock())
  try {
    await openDock(ui)
    const dialog = ui.container.querySelector('[role="dialog"][aria-label="Botに依頼"]')!
    assert.ok(dialog)
    assert.equal(dialog.querySelector("header img"), null)
    assert.match(dialog.querySelector("fieldset")?.textContent ?? "", /Ready.*Aの対象.*担当エージェント.*QA/s)
    const area = dialog.querySelector<HTMLTextAreaElement>('textarea[aria-label="AIへの指示・プロンプト"]')!
    assert.equal(area.getAttribute("maxlength"), null, "pastes must remain intact for the overflow warning")
    assert.equal(dialog.querySelector('button[aria-label="音声で指示を入力"]'), null, "unsupported browsers keep text input")
    await enterInstruction(ui.container, "要約してください")
    assert.match(dialog.textContent ?? "", /8 \/ 1,000文字/)
    await ui.click("クリア")
    assert.equal(area.value, "")
    assert.equal(dialog.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled, true)
    assert.match(dialog.textContent ?? "", /参照するドキュメント・資料/)
    assert.equal(dialog.querySelectorAll('button[type="submit"]').length, 1)
  } finally { delete globalThis.__dockLocation; await ui.close() }
})

test("a pasted reference line with trailing spaces never selects or sends a document", async t => {
  assigneeEntry(t)
  globalThis.__dockLocation = { pathname: "/tasks/1", search: "" }
  t.after(() => { delete globalThis.__dockLocation })
  const ui = await mount(dock())
  try {
    await openDock(ui)
    const text = "調べて\n参考資料：[別のスペース](/documents/1)"
    await enterInstruction(ui.container, text)
    assert.equal(ui.container.querySelectorAll('[aria-label="資料「別のスペース」を外す"]').length, 0)
    await enterInstruction(ui.container, text + "  ")
    await ui.click("資料を追加・連携する")
    await waitCandidates()
    assert.equal(ui.container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked, false)
    await ui.click("この内容でBotに依頼する")
    const body = JSON.parse(ui.calls.find(call => call.method === "POST")!.body)
    assert.equal(body.reference_document_ids, undefined)
    assert.equal(body.instruction, "調べて")
  } finally { await ui.close() }
})

test("reference candidates exclude the source, protected, closed and sheet documents", async t => {
  assigneeEntry(t)
  globalThis.__dockLocation = { pathname: "/documents/1", search: "" }
  t.after(() => { delete globalThis.__dockLocation })
  const ui = await mount(dock(), { referenceDocuments: [
    { id: "1", title: "依頼元" }, { id: "2", title: "保護中の原稿", protection_enabled: true },
    { id: "3", title: "削除済み", closed_at: "2026-11-01" }, { id: "4", title: "シート", content_format: "sheet" },
    { id: "5", title: "参照可能", content_format: "page" },
  ] })
  try {
    await openDock(ui)
    await ui.click("資料を追加・連携する")
    await waitCandidates()
    const labels = [...ui.container.querySelectorAll('input[type="checkbox"]')].map(box => box.closest("label")?.textContent)
    assert.deepEqual(labels, ["参照可能プロジェクト未所属"])
    assert.doesNotMatch(ui.container.textContent!, /削除済み|シート|保護中の原稿/)
  } finally { await ui.close() }
})

test("the composer sends visible instructions and selected IDs separately", async t => {
  assigneeEntry(t)
  globalThis.__dockLocation = { pathname: "/tasks/1", search: "" }
  t.after(() => { delete globalThis.__dockLocation })
  const ui = await mount(dock())
  try {
    await openDock(ui)
    await enterInstruction(ui.container, "要点を確認")
    await ui.click("対象読者・狙い")
    await ui.click("避けたいこと（NG）")
    assert.equal(ui.container.querySelector("textarea")!.value, "要点を確認\n\n対象読者：\n狙い：\n\n避けたいこと（NG）：")
    await enterInstruction(ui.container, "要点を確認")
    await ui.click("誤字・ファクトチェック")
    assert.match(ui.container.querySelector("textarea")!.value, /要点を確認\n\n誤字や表記/)
    assert.doesNotMatch(ui.container.textContent ?? "", /出力形式|トーン|未処理の依頼を確認|未処理を再確認/)
    assert.equal(ui.calls.some(c => c.path === "/api/v1/bot/requests" && !c.search), false)
    await ui.click("資料を追加・連携する")
    await waitCandidates()
    const boxes = [...ui.container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')]
    assert.equal(boxes.length, 2)
    for (const box of boxes) await act(async () => box.click())
    const instruction = ui.container.querySelector("textarea")!.value
    assert.doesNotMatch(instruction, /出力形式|トーン|Markdown/)
    assert.doesNotMatch(instruction, /参考資料|\/documents\//)
    assert.equal(ui.container.querySelectorAll('[aria-label^="資料「"]').length, 2)
    await act(async () => ui.container.querySelector<HTMLButtonElement>('button[aria-label="閉じる"]')!.click())
    await openDock(ui)
    assert.equal(ui.container.querySelector("textarea")!.value, instruction)
    const remove = ui.container.querySelector<HTMLButtonElement>('button[aria-label="資料「Aの候補」を外す"]')!
    await act(async () => remove.click())
    assert.equal(ui.container.querySelectorAll('[aria-label^="資料「"]').length, 1)
    assert.equal(ui.container.querySelector("textarea")!.value, instruction)
    await ui.click("この内容でBotに依頼する")
    const saved = JSON.parse(ui.calls.find(call => call.method === "POST")!.body)
    assert.equal(saved.instruction, instruction)
    assert.equal(saved.include_source_text, true)
    assert.equal(saved.source_kind, "task")
    assert.equal(saved.source_id, "1")
    assert.equal(saved.references, undefined)
    assert.deepEqual(saved.reference_document_ids, ["2"])
    assert.equal(saved.output_format, undefined)
    assert.equal(saved.tone, undefined)
    assert.deepEqual(Object.keys(saved).sort(), ["client_operation_id", "connection_id", "expected_source_version", "include_source_text", "instruction", "operation", "reference_document_ids", "source_id", "source_kind"])
    assert.equal(ui.calls.filter(call => call.path === "/api/v1/documents").every(call => call.method === "GET"), true)
  } finally { await ui.close() }
})

test("1000-character overflow is visible and helpers never truncate the instruction", async t => {
  assigneeEntry(t)
  globalThis.__dockLocation = { pathname: "/tasks/1", search: "" }
  t.after(() => { delete globalThis.__dockLocation })
  const ui = await mount(dock())
  try {
    await openDock(ui)
    await enterInstruction(ui.container, "あ".repeat(1000))
    await ui.click("対象読者・狙い")
    await ui.click("避けたいこと（NG）")
    assert.equal(ui.container.querySelector("textarea")!.value, "あ".repeat(1000))
    assert.match(ui.container.textContent!, /追加すると1,000文字を超えます/)
    await ui.click("競合調査・論点整理")
    assert.equal(ui.container.querySelector("textarea")!.value, "あ".repeat(1000))
    assert.match(ui.container.textContent!, /追加すると1,000文字を超えます/)
    await ui.click("資料を追加・連携する")
    await waitCandidates()
    await act(async () => ui.container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click())
    assert.equal(ui.container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked, true)
    assert.equal(ui.container.querySelector("textarea")!.value.length, 1000)
    await enterInstruction(ui.container, "あ".repeat(1001))
    const submit = ui.container.querySelector<HTMLButtonElement>('button[type="submit"]')!
    assert.equal(submit.disabled, true)
    assert.equal(ui.container.querySelector("textarea")!.value.length, 1001)
    assert.equal(ui.container.querySelector("textarea")!.getAttribute("aria-invalid"), "true")
    assert.equal(ui.calls.some(call => call.method === "POST"), false)
    await ui.click("クリア")
    await act(async () => ui.container.querySelector<HTMLButtonElement>('button[aria-label="直前の入力を元に戻す"]')!.click())
    assert.equal(ui.container.querySelector("textarea")!.value.length, 1001)
  } finally { await ui.close() }
})

test("the header chooses an eligible Bot and locks that choice while saving", async t => {
  assigneeEntry(t)
  globalThis.__dockLocation = { pathname: "/tasks/1", search: "" }
  t.after(() => { delete globalThis.__dockLocation })
  const second = "44444444-4444-4444-8444-444444444444"
  const ui = await mount(dock(), { holdSave: true, previewConnections: [
    { id: "22222222-2222-4222-8222-222222222222", client_name: "調査用Bot", can_draft: true },
    { id: second, client_name: "校正用Bot", can_draft: true },
    { id: "55555555-5555-4555-8555-555555555555", client_name: "読み取り専用Bot", can_draft: false },
  ] })
  try {
    await openDock(ui)
    const picker = ui.container.querySelector<HTMLButtonElement>('button[aria-label="担当エージェントを選ぶ"]')!
    await act(async () => picker.click())
    assert.equal(picker.getAttribute("aria-expanded"), "true")
    const options = [...ui.container.querySelectorAll<HTMLButtonElement>('[role="option"]')]
    assert.deepEqual(options.map(option => option.textContent), ["調査用Bot", "校正用Bot"])
    assert.equal(document.activeElement, options[0])
    await act(async () => options[0].dispatchEvent(new win.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })))
    assert.equal(document.activeElement, options[1])
    await act(async () => options[1].dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true })))
    assert.equal(picker.getAttribute("aria-expanded"), "false")
    assert.ok(ui.container.querySelector('[role="dialog"][aria-label="Botに依頼"]'))
    await act(async () => picker.click())
    await act(async () => options[1].click())
    assert.equal(picker.getAttribute("aria-expanded"), "false")
    assert.equal(ui.container.querySelector<HTMLSelectElement>('select[aria-label="担当エージェント"]')!.value, second)
    assert.equal(document.activeElement, picker)
    await enterInstruction(ui.container)
    await ui.click("この内容でBotに依頼する")
    assert.equal(picker.disabled, true)
    assert.equal(JSON.parse(ui.calls.find(call => call.method === "POST")!.body).connection_id, second)
    assert.equal(ui.calls.some(call => call.method === "PUT"), false, "a valid shared MCP route stays unchanged")
    await ui.releaseSave()
  } finally { await ui.close() }
})

test("unavailable references prompt a new selection and a different owner cannot inherit it", async t => {
  assigneeEntry(t)
  globalThis.__dockLocation = { pathname: "/tasks/1", search: "" }
  t.after(() => { delete globalThis.__dockLocation })
  const ui = await mount(dock(), { saveError: { status: 422, code: "reference_unavailable", message: "unavailable" } })
  try {
    await openDock(ui)
    await enterInstruction(ui.container, "要点を確認")
    await ui.click("資料を追加・連携する")
    await waitCandidates()
    await act(async () => ui.container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click())
    await ui.click("この内容でBotに依頼する")
    assert.match(ui.container.textContent!, /利用できない資料があります。資料を選び直してください。/)
    assert.equal(ui.container.querySelector("textarea")!.value, "要点を確認")
    assert.equal(ui.container.querySelectorAll('[aria-label^="資料「"]').length, 1)
    await ui.switchToB()
    await ui.render(dock("owner-b"))
    await openDock(ui)
    assert.equal(ui.container.querySelectorAll('[aria-label^="資料「"]').length, 0)
    assert.equal(ui.container.querySelector("textarea")!.value, "")
  } finally { await ui.close() }
})

test("additional reference results from the previous owner cannot appear after an account switch", async t => {
  assigneeEntry(t)
  globalThis.__dockLocation = { pathname: "/tasks/1", search: "" }
  t.after(() => { delete globalThis.__dockLocation })
  const ui = await mount(dock())
  try {
    await openDock(ui)
    const baseFetch = globalThis.fetch
    let release: (() => void) | undefined
    globalThis.fetch = async (url, init) => new URL(String(url)).pathname === "/api/v1/documents"
      ? new Promise(resolve => { release = () => resolve(json({ documents: [{ id: "8", title: "PRIVATE_A_REFERENCE" }] })) })
      : baseFetch(url, init)
    await ui.click("資料を追加・連携する")
    await waitCandidates()
    assert.ok(release)
    await ui.switchToB()
    await ui.render(dock("owner-b"))
    await act(async () => release!())
    assert.doesNotMatch(ui.container.textContent!, /PRIVATE_A_REFERENCE/)
    assert.equal(ui.calls.some(call => call.method === "POST"), false)
  } finally { await ui.close() }
})

test("voice input is opt-in, appends final text and ignores events after clear or save", async t => {
  assigneeEntry(t)
  globalThis.__dockLocation = { pathname: "/tasks/1", search: "" }
  const instances: FakeRecognition[] = []
  class FakeRecognition {
    lang = ""; interimResults = false; continuous = false
    onresult: ((event: unknown) => void) | null = null
    onerror: ((event: unknown) => void) | null = null
    onend: (() => void) | null = null
    starts = 0; aborts = 0
    constructor() { instances.push(this) }
    start() { this.starts++ }
    stop() { this.onend?.() }
    abort() { this.aborts++; this.onend?.() }
    result(text: string, final = true) { this.onresult?.({ resultIndex: 0, results: [{ isFinal: final, 0: { transcript: text } }] }) }
  }
  Object.defineProperty(win, "SpeechRecognition", { configurable: true, value: FakeRecognition })
  t.after(() => { delete win.SpeechRecognition; delete globalThis.__dockLocation })
  const ui = await mount(dock(), { holdSave: true })
  try {
    await openDock(ui)
    assert.equal(instances.length, 0)
    await enterInstruction(ui.container, "元の指示")
    const mic = () => ui.container.querySelector<HTMLButtonElement>('button[title="ブラウザの音声認識で指示を入力"]')!
    await act(async () => mic().click())
    assert.equal(instances.at(-1)!.lang, "ja-JP")
    await act(async () => instances.at(-1)!.result("途中の文字", false))
    assert.equal(ui.container.querySelector("textarea")!.value, "元の指示")
    await act(async () => instances.at(-1)!.result("音声で追加"))
    assert.equal(ui.container.querySelector("textarea")!.value, "元の指示\n\n音声で追加")
    const first = instances.at(-1)!
    await ui.click("クリア")
    assert.equal(first.aborts, 1)
    await act(async () => first.result("遅れて届いた文字"))
    assert.equal(ui.container.querySelector("textarea")!.value, "")
    await act(async () => mic().click())
    await act(async () => instances.at(-1)!.onerror?.({ error: "not-allowed" }))
    assert.match(ui.container.textContent!, /マイクの利用が許可されていません/)
    await enterInstruction(ui.container, "保存する指示")
    const leaving = instances.at(-1)!
    await ui.click("履歴一覧")
    assert.equal(leaving.aborts, 1, "switching away from the instruction stops recognition")
    await act(async () => leaving.result("履歴を見ている間の遅延文字"))
    await ui.click("依頼する")
    assert.equal(ui.container.querySelector("textarea")!.value, "保存する指示")
    await act(async () => mic().click())
    const closing = instances.at(-1)!
    await act(async () => ui.container.querySelector<HTMLButtonElement>('button[aria-label="閉じる"]')!.click())
    assert.equal(closing.aborts, 1)
    await act(async () => closing.result("閉じた後の遅延文字"))
    await openDock(ui)
    assert.equal(ui.container.querySelector("textarea")!.value, "保存する指示")
    await act(async () => mic().click())
    const second = instances.at(-1)!
    await ui.click("この内容でBotに依頼する")
    assert.equal(second.aborts, 1)
    await act(async () => second.result("保存中の遅延文字"))
    assert.equal(ui.container.querySelector("textarea")!.value, "保存する指示")
    await ui.releaseSave()
  } finally { await ui.close() }
})

test("a connection without notification support offers only the deadline mode", async t => {
  assigneeEntry(t)
  globalThis.__dockLocation = { pathname: "/tasks/1", search: "" }
  const ui = await mount(dock(), { conversations: true })
  try {
    await openDock(ui)
    assert.equal(ui.container.querySelector('input[value="immediate"]'), null)
    assert.equal(ui.container.querySelector<HTMLInputElement>('input[value="deadline"]')?.checked, true)
    assert.ok(ui.container.querySelector('input[type="datetime-local"]'))
    await ui.click("キャンセル")
    assert.equal(ui.container.querySelector('[role="dialog"]'), null)
  } finally { delete globalThis.__dockLocation; await ui.close() }
})


test("a retained immediate draft falls back to deadline when notification becomes unavailable", async t => {
  setupConversation(t)
  const ui = await mount(dock(), { conversations: true })
  try {
    await openDock(ui)
    await enterInstruction(ui.container)
    await selectMode(ui, "immediate")
    await ui.click("キャンセル")
    globalThis.__botAssignees[0].can_wake = false
    await openDock(ui)
    assert.equal(ui.container.querySelector('input[value="immediate"]'), null)
    assert.equal(ui.container.querySelector<HTMLInputElement>('input[value="deadline"]')?.checked, true)
    assert.equal(ui.container.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled, true)
    const future = new Date(Date.now() + 86400000)
    const value = `${future.getFullYear()}-${String(future.getMonth()+1).padStart(2,"0")}-${String(future.getDate()).padStart(2,"0")}T12:30`
    await enterDeadline(ui, value)
    await ui.click("この内容でBotに依頼する")
    const body = JSON.parse(ui.calls.find(c => c.path === "/api/v1/bot/requests" && c.method === "POST")!.body)
    assert.equal(body.request_mode, "deadline")
    assert.equal(body.due_at, new Date(value).toISOString())
  } finally { await ui.close() }
})


test("Project sheet context resolves only an explicit documents view and keeps an open Task first",()=>{
 assert.deepEqual(botRequestSourceFromLocation("/projects/41","?view=documents&document=12"),{kind:"document",id:"12",label:"表示中のドキュメント"})
 assert.equal(botRequestSourceFromLocation("/projects/41","?view=documents&document=12&task=9")?.kind,"task")
 for(const search of ["?view=tasks&document=12","?document=12","?view=documents&document=0","?view=documents&document=12&document=13","?view=documents&document=9223372036854775808"])assert.equal(botRequestSourceFromLocation("/projects/41",search),null)
 assert.equal(botRequestSourceFromLocation("/projects/new","?view=documents&document=12"),null)
})


test("Project sheet opens in the mascot, blocks unsaved source data and keeps the request through saving",async t=>{
 assigneeEntry(t);globalThis.__dockLocation={pathname:"/projects/41",search:"?view=documents&document=1"};t.after(()=>{delete globalThis.__dockLocation})
 const sheet=(reason:string|null,revision=0,owner="owner-a")=>createElement(BotRequestDockProvider,{owner},createElement(CreateFab),createElement(SheetBotRequests,{owner,documentId:"1",revision,blockedReason:reason}))
 const ui=await mount(sheet("シートの保存を待ってください"))
 try{
  await openDock(ui);assert.ok(ui.container.querySelector('[role="dialog"][aria-label="Botに依頼"]'));assert.match(ui.container.textContent??"",/列名と全行.*リンク先の本文や未保存/);
  await enterInstruction(ui.container,"保存済みのシート全体を確認して下書きに保存")
  await act(async()=>ui.container.querySelector("form")!.requestSubmit());assert.equal(ui.calls.some(c=>c.method==="POST"),false)
  const before=ui.calls.filter(c=>c.path.endsWith("/preview")).length
  await ui.render(sheet(null,1));assert.equal(ui.container.querySelector("textarea")?.value,"保存済みのシート全体を確認して下書きに保存");assert.ok(ui.calls.filter(c=>c.path.endsWith("/preview")).length>before)
  await ui.click("この内容でBotに依頼する");const post=ui.calls.find(c=>c.method==="POST"&&c.path==="/api/v1/bot/requests");assert.ok(post);const body=JSON.parse(post.body);assert.equal(body.source_kind,"document");assert.equal(body.source_id,"1");assert.equal(body.include_source_text,true)
 }finally{await ui.close()}
})

test("sheet readiness is scoped to the displayed owner and selected Document",async t=>{
 assigneeEntry(t);globalThis.__dockLocation={pathname:"/documents/2",search:""};t.after(()=>{delete globalThis.__dockLocation})
 const render=(owner:string,sourceOwner=owner)=>createElement(BotRequestDockProvider,{owner},createElement(CreateFab),createElement(SheetBotRequests,{owner:sourceOwner,documentId:"1",revision:0,blockedReason:"PRIVATE_A_BLOCK"}))
 const ui=await mount(render("owner-a"))
 try{
  await openDock(ui);await enterInstruction(ui.container);assert.doesNotMatch(ui.container.textContent??"",/PRIVATE_A_BLOCK/);assert.equal([...ui.container.querySelectorAll("button")].find(b=>b.textContent==="この内容でBotに依頼する")?.disabled,false)
  await ui.switchToB();await ui.render(render("owner-b","owner-a"));await openDock(ui);await enterInstruction(ui.container);assert.doesNotMatch(ui.container.textContent??"",/PRIVATE_A_BLOCK/);assert.match(ui.container.textContent??"",/Bの対象/)
 }finally{await ui.close()}
})
test("oversized saved sheets are blocked instead of silently dropping rows",async t=>{
 assigneeEntry(t);globalThis.__dockLocation={pathname:"/documents/1",search:""};t.after(()=>{delete globalThis.__dockLocation})
 const ui=await mount(createElement(BotRequestDockProvider,{owner:"owner-a"},createElement(CreateFab),createElement(SheetBotRequests,{owner:"owner-a",documentId:"1",revision:0,blockedReason:null})),{previewBytes:20000})
 try {await openDock(ui);await enterInstruction(ui.container);assert.match(ui.container.textContent??"",/長い本文を切り捨てて送ることはありません/);assert.equal([...ui.container.querySelectorAll("button")].find(b=>b.textContent==="この内容でBotに依頼する")?.disabled,true);assert.equal(ui.calls.some(c=>c.method==="POST"),false)}finally{await ui.close()}
})


test("deadline guidance defaults only blank input, preserves edits and rejects a manually early request", async t => {
 setupConversation(t);globalThis.__botAssignees[0].can_wake=false
 const previousViewport={width:win.innerWidth,height:win.innerHeight};t.after(()=>win.happyDOM.setWindowSize(previousViewport))
 win.happyDOM.setWindowSize({width:375,height:812})
 const now=Date.now(),guidance={min_due_at:new Date(now+330000).toISOString(),recommended_due_at:new Date(now+930000).toISOString(),max_due_at:new Date(now+7*86400000).toISOString()}
 const ui=await mount(dock(),{conversations:true,deadlineGuidance:guidance})
 try{
  await openDock(ui);await enterInstruction(ui.container)
  const input=ui.container.querySelector<HTMLInputElement>('input[type="datetime-local"]')!
  assert.equal(input.value,localDeadlineValue(guidance.recommended_due_at,true))
  assert.equal(input.min,localDeadlineValue(guidance.min_due_at,true));assert.equal(input.max,localDeadlineValue(guidance.max_due_at))
  assert.match(ui.container.textContent??"",/早くて.*日本時間.*推奨は.*日本時間.*保証/s)
  await enterDeadline(ui,localDeadlineValue(new Date(now+60000).toISOString()))
  await act(async()=>ui.container.querySelector('form')!.dispatchEvent(new win.Event('submit',{bubbles:true,cancelable:true})))
  assert.equal(ui.calls.some(c=>c.method==='POST'),false)
  assert.match(ui.container.querySelector('[role="alert"]')?.textContent??'',/最短.*日本時間/)
  const chosen=localDeadlineValue(new Date(now+86400000).toISOString())
  await enterDeadline(ui,chosen)
  await act(async()=>ui.container.querySelector<HTMLButtonElement>('button[aria-label="閉じる"]')!.click())
  guidance.recommended_due_at=new Date(now+1800000).toISOString()
  await openDock(ui)
  assert.equal(ui.container.querySelector<HTMLInputElement>('input[type="datetime-local"]')!.value,chosen)
  await ui.click("この内容でBotに依頼する")
  const saved=JSON.parse(ui.calls.find(c=>c.method==='POST')!.body)
  assert.equal(saved.due_at,new Date(chosen).toISOString())
 }finally{await ui.close()}
})

test('auto-filled deadlines keep the same operation payload across an ambiguous save and reopen',async t=>{
 setupConversation(t)
 const now=Date.now(),guidance={min_due_at:new Date(now).toISOString(),recommended_due_at:new Date(now+900000).toISOString(),max_due_at:new Date(now+7*86400000).toISOString()}
 const ui=await mount(dock(),{conversations:true,deadlineGuidance:guidance,saveError:{status:503,code:'unknown',message:'結果を確認できません'}})
 try{
  await openDock(ui);await enterInstruction(ui.container);await ui.click('この内容でBotに依頼する')
  const first=ui.calls.find(c=>c.method==='POST')!;assert.ok(first)
  await act(async()=>ui.container.querySelector<HTMLButtonElement>('button[aria-label="閉じる"]')!.click())
  guidance.recommended_due_at=new Date(now+1800000).toISOString()
  await openDock(ui);await ui.click('この内容でBotに依頼する')
  const posts=ui.calls.filter(c=>c.method==='POST');assert.equal(posts.length,2)
  assert.deepEqual(JSON.parse(posts[0].body),JSON.parse(posts[1].body))
 }finally{await ui.close()}
})

test('a server deadline rejection refreshes the bounds while preserving input without replaying POST',async t=>{
 setupConversation(t)
 const now=Date.now(),guidance={min_due_at:new Date(now).toISOString(),recommended_due_at:new Date(now+900000).toISOString(),max_due_at:new Date(now+7*86400000).toISOString()}
 const ui=await mount(dock(),{conversations:true,deadlineGuidance:guidance,saveError:{status:422,code:'invalid_deadline',message:'最短の目安以降を選んでください',details:{min_due_at:new Date(now+2*86400000).toISOString()}}})
 try{
  await openDock(ui);await enterInstruction(ui.container)
  const chosen=localDeadlineValue(new Date(now+86400000).toISOString())
  await enterDeadline(ui,chosen)
  guidance.min_due_at=new Date(now+2*86400000).toISOString();guidance.recommended_due_at=new Date(now+3*86400000).toISOString()
  await ui.click('この内容でBotに依頼する')
  const input=ui.container.querySelector<HTMLInputElement>('input[type="datetime-local"]')!
  assert.equal(input.value,chosen);assert.equal(input.min,localDeadlineValue(guidance.min_due_at,true))
  assert.match(ui.container.querySelector('[role="alert"]')?.textContent??'',/最短/)
  assert.equal(ui.calls.filter(c=>c.method==='POST').length,1)
  assert.ok(ui.calls.filter(c=>c.path.endsWith('/preview')).length>=2)
 }finally{await ui.close()}
})

test('deadline display, defaults and validation follow the selected connection instead of the first preview connection', async t=>{
 setupConversation(t);globalThis.__botAssignees[0].can_wake=false
 const now=Date.now(),selectedId=globalThis.__botAssignees[0].connection_id
 const firstWindow={min_due_at:new Date(now).toISOString(),recommended_due_at:new Date(now+600000).toISOString(),max_due_at:new Date(now+7*86400000).toISOString()}
 const selectedWindow={...firstWindow,min_due_at:new Date(now+1200000).toISOString(),recommended_due_at:new Date(now+1200000).toISOString()}
 const connections=[
  {id:'11111111-1111-4111-8111-111111111111',client_name:'別のBot',can_draft:true,can_status:false,can_wake:true,deadline_window:firstWindow},
  {id:selectedId,client_name:'Muse',can_draft:true,can_status:false,can_wake:false,deadline_window:selectedWindow},
 ]
 const ui=await mount(dock(),{conversations:true,deadlineGuidance:firstWindow,previewConnections:connections})
 try{
  await openDock(ui);await enterInstruction(ui.container)
  const input=ui.container.querySelector<HTMLInputElement>('input[type="datetime-local"]')!
  assert.equal(input.min,localDeadlineValue(selectedWindow.min_due_at,true))
  assert.equal(input.value,localDeadlineValue(selectedWindow.recommended_due_at,true))
  assert.deepEqual([...ui.container.querySelectorAll('[aria-label="完了希望日時の目安"] time')].map(node=>node.getAttribute('datetime')),[selectedWindow.min_due_at,selectedWindow.recommended_due_at])
  await enterDeadline(ui,localDeadlineValue(new Date(now+900000).toISOString()))
  await act(async()=>ui.container.querySelector('form')!.dispatchEvent(new win.Event('submit',{bubbles:true,cancelable:true})))
  assert.equal(ui.calls.some(c=>c.method==='POST'),false)
  assert.match(ui.container.querySelector('[role="alert"]')?.textContent??'',/最短.*日本時間/)
  const chosen=localDeadlineValue(new Date(now+86400000).toISOString())
  await enterDeadline(ui,chosen)
  await act(async()=>ui.container.querySelector<HTMLButtonElement>('button[aria-label="閉じる"]')!.click())
  selectedWindow.min_due_at=new Date(now+1800000).toISOString()
  await openDock(ui)
  assert.equal(ui.container.querySelector<HTMLInputElement>('input[type="datetime-local"]')!.min,localDeadlineValue(selectedWindow.min_due_at,true))
  assert.equal(ui.container.querySelector<HTMLInputElement>('input[type="datetime-local"]')!.value,chosen)
  await ui.click('この内容でBotに依頼する')
  const saved=JSON.parse(ui.calls.find(c=>c.method==='POST')!.body)
  assert.equal(saved.connection_id,selectedId);assert.equal(saved.due_at,new Date(chosen).toISOString())
 }finally{await ui.close()}
})


function overnightFlag(t: TestContext, value: string | undefined) {
  const previous = process.env.NEXT_PUBLIC_BOT_REQUEST_OVERNIGHT_ENABLED
  if (value === undefined) delete process.env.NEXT_PUBLIC_BOT_REQUEST_OVERNIGHT_ENABLED
  else process.env.NEXT_PUBLIC_BOT_REQUEST_OVERNIGHT_ENABLED = value
  t.after(() => { if (previous === undefined) delete process.env.NEXT_PUBLIC_BOT_REQUEST_OVERNIGHT_ENABLED; else process.env.NEXT_PUBLIC_BOT_REQUEST_OVERNIGHT_ENABLED = previous })
}
const queueOf = (pending: number) => ({ enabled: true, limit: 10, queues: [{ connection_id: "22222222-2222-4222-8222-222222222222", pending }] })

test("overnight references are separate IDs and do not consume the 500-character note", async t => {
  overnightFlag(t, "true")
  setupConversation(t)
  const ui = await mount(dock(), { conversations: true, overnight: queueOf(0) })
  try {
    await openDock(ui)
    await selectMode(ui, "overnight")
    const original = "𠮷".repeat(500)
    await enterInstruction(ui.container, original)
    await ui.click("資料を追加・連携する")
    await waitCandidates()
    const checkbox = ui.container.querySelector<HTMLInputElement>('input[type="checkbox"]')!
    await act(async () => checkbox.click())
    assert.equal(ui.container.querySelector("textarea")!.value, original)
    assert.equal(checkbox.checked, true)
    assert.match(ui.container.textContent!, /500 \/ 500文字/)
    await ui.click("この内容でBotに依頼する")
    const posts = ui.calls.filter(call => call.method === "POST")
    assert.equal(posts.length, 1)
    const body = JSON.parse(posts[0].body)
    assert.equal(body.request_mode, "overnight")
    assert.equal(body.overnight_note, original)
    assert.deepEqual(body.reference_document_ids, ["1"])
    assert.equal(body.include_source_text, true)
    for (const key of ["instruction", "references", "due_at"]) assert.equal(Object.hasOwn(body, key), false)
  } finally { await ui.close() }
})

test("reference limit disables only unchecked choices and freeing a slot allows another", async t => {
  assigneeEntry(t)
  globalThis.__dockLocation = { pathname: "/tasks/1", search: "" }
  t.after(() => { delete globalThis.__dockLocation })
  const ui = await mount(dock(), { referenceDocuments: Array.from({ length: 13 }, (_, i) => ({ id: String(i + 1), title: "資料" + i })) })
  try {
    await openDock(ui)
    await enterInstruction(ui.container, "要点を確認")
    await ui.click("資料を追加・連携する")
    await waitCandidates()
    const choices = [...ui.container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')]
    for (const item of choices.slice(0, 12)) await act(async () => item.click())
    assert.equal(choices[12].disabled, true)
    await act(async () => choices[0].click())
    assert.equal(choices[12].disabled, false)
    await act(async () => choices[12].click())
    await ui.click("この内容でBotに依頼する")
    const saved = JSON.parse(ui.calls.find(call => call.method === "POST")!.body)
    assert.deepEqual(saved.reference_document_ids, Array.from({ length: 12 }, (_, i) => String(i + 2)))
  } finally { await ui.close() }
})

for (const enabled of [false, true]) {
  for (const picker of ["依頼対象", "参考資料"]) {
    test(`Botの${picker}は初期表示・検索とも投稿設定を20件の上限より先に適用する (${enabled})`, async t => {
      assigneeEntry(t)
      setPostsEnabled(t, enabled)
      const ui = await mount(dock(), { referenceDocuments: [
        { id: "21", title: "企画の投稿", document_kind: "post" },
        ...Array.from({ length: 19 }, (_, i) => ({ id: String(i + 1), title: `資料${i + 1}`, document_kind: "knowledge" })),
        { id: "20", title: "企画の原本", document_kind: "knowledge" },
      ] })
      try {
        await openDock(ui)
        await waitCandidates()
        const taskCall = ui.calls.find(call => call.path === "/api/v1/tasks")
        assert.ok(taskCall)
        assert.equal(new URLSearchParams(taskCall.search).has("document_kind"), false)
        const target = picker === "依頼対象"
        const select = ui.container.querySelectorAll("select")[target ? 0 : 1]
        await act(async () => {
          select.value = target ? "document" : "1"
          select.dispatchEvent(new win.Event("change", { bubbles: true }))
        })
        if (!target) await ui.click("資料を追加・連携する")

        for (const query of ["", "企画"]) {
          if (query) {
            const input = ui.container.querySelector('input[type="search"]')
            assert.ok(input)
            await act(async () => {
              Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")?.set?.call(input, query)
              input.dispatchEvent(new win.Event("input", { bubbles: true }))
            })
          }
          await waitCandidates()
          const call = ui.calls.filter(c => c.path === "/api/v1/documents").at(-1)
          assert.ok(call)
          const params = new URLSearchParams(call.search)
          assert.equal(params.get("limit"), "20")
          assert.equal(params.get("q"), query || null)
          assert.equal(params.get("document_kind"), enabled ? null : "knowledge")
          const candidates = target
            ? [...ui.container.querySelectorAll("select")[1].options].slice(1)
            : [...ui.container.querySelectorAll('input[type="checkbox"]')].map(box => box.closest("label"))
          assert.equal(candidates.length, query ? (enabled ? 2 : 1) : 20)
          assert.equal(candidates.some(row => row.textContent.includes("企画の投稿")), enabled)
          assert.equal(candidates.some(row => row.textContent.includes("企画の原本")), !enabled || !!query)
        }
      } finally { await ui.close() }
    })
  }
}

test("reference candidates distinguish identical titles with their project names", async t => {
  assigneeEntry(t)
  globalThis.__dockLocation = { pathname: "/tasks/1", search: "" }
  t.after(() => { delete globalThis.__dockLocation })
  const ui = await mount(dock(), { referenceDocuments: [
    { id: "11", title: "同じ資料名", project: { id: "1", name: "企画プロジェクト" } },
    { id: "12", title: "同じ資料名", project: { id: "2", name: "調査プロジェクト" } },
    { id: "13", title: "同じ資料名", project: null },
    { id: "14", title: "同じ資料名", project: { id: "3", name: "" } },
  ] })
  try {
    await openDock(ui)
    await ui.click("資料を追加・連携する")
    await waitCandidates()
    const options = [...ui.container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')]
    assert.deepEqual(options.map(node => node.closest("label")?.textContent), [
      "同じ資料名企画プロジェクト", "同じ資料名調査プロジェクト", "同じ資料名プロジェクト未所属", "同じ資料名名称未設定のプロジェクト",
    ])
    await act(async () => options[1].click())
    assert.equal(ui.container.querySelector("textarea")!.value, "")
    const remove = ui.container.querySelector('[aria-label="資料「同じ資料名」を外す"]')
    assert.match(remove?.parentElement?.textContent ?? "", /調査プロジェクト/)
    assert.equal(options[0].checked, false)
    assert.equal(options[1].checked, true)
    assert.equal(ui.calls.some(call => call.method !== "GET"), false)
  } finally { await ui.close() }
})

test("朝までに saves the fixed template with a note, the queue count and no client due time", async t => {
  overnightFlag(t, "true")
  setupConversation(t)
  const ui = await mount(dock(), { conversations: true, overnight: queueOf(3) })
  try {
    await openDock(ui)
    await enterInstruction(ui.container, "通常の依頼文")
    await selectMode(ui, "overnight")
    const text = ui.container.textContent ?? ""
    assert.match(text, /完了希望の朝7時/)
    assert.match(text, /Bot側の夜間設定が必要/)
    assert.match(text, /通知は保存時に送られる場合があります/)
    assert.match(text, /今夜 3\/10件/)
    assert.match(text, /0 \/ 500文字/)
    assert.equal(ui.container.querySelector('textarea[aria-label="AIへの指示・プロンプト"]'), null)
    const note = ui.container.querySelector<HTMLTextAreaElement>("textarea")!
    await act(async () => {
      Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value")?.set?.call(note, " 明るめに ")
      note.dispatchEvent(new win.Event("input", { bubbles: true }))
    })
    assert.match(ui.container.textContent ?? "", /4 \/ 500文字/)
    await ui.click("この内容でBotに依頼する")
    const posts = ui.calls.filter(c => c.path === "/api/v1/bot/requests" && c.method === "POST")
    assert.equal(posts.length, 1)
    const body = JSON.parse(posts[0].body)
    assert.equal(body.request_mode, "overnight")
    assert.equal(body.overnight_note, "明るめに")
    assert.equal(body.operation, "create_document_draft")
    assert.equal(body.include_source_text, true)
    for (const absent of ["instruction", "due_at", "target_status"]) assert.equal(Object.hasOwn(body, absent), false, absent)
  } finally { await ui.close() }
})

test("朝までに stays hidden unless the screen flag and the Worker readiness are both on", async t => {
  for (const [flag, overnight] of [[undefined, queueOf(0)], ["TRUE", queueOf(0)], ["true", { ...queueOf(0), enabled: false }], ["true", undefined]] as const) {
    overnightFlag(t, flag)
    setupConversation(t)
    const ui = await mount(dock(), { conversations: true, overnight })
    try {
      await openDock(ui)
      assert.equal(ui.container.querySelector('input[value="overnight"]'), null)
      assert.equal(ui.container.querySelector<HTMLInputElement>('input[value="deadline"]')?.checked, true)
      assert.doesNotMatch(ui.container.textContent ?? "", /朝までに/)
    } finally { await ui.close() }
  }
})

test("a full overnight queue blocks saving and an over-long note is not sent", async t => {
  overnightFlag(t, "true")
  setupConversation(t)
  const ui = await mount(dock(), { conversations: true, overnight: queueOf(10) })
  try {
    await openDock(ui)
    await selectMode(ui, "overnight")
    assert.match(ui.container.textContent ?? "", /今夜 10\/10件（上限です。朝の処理が終わってから追加してください）/)
    const submit = [...ui.container.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent?.includes("この内容でBotに依頼する"))!
    assert.equal(submit.disabled, true)
  } finally { await ui.close() }
  const second = await mount(dock(), { conversations: true, overnight: queueOf(1) })
  try {
    await openDock(second)
    await selectMode(second, "overnight")
    const note = second.container.querySelector<HTMLTextAreaElement>("textarea")!
    await act(async () => {
      Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value")?.set?.call(note, "𠮷".repeat(501))
      note.dispatchEvent(new win.Event("input", { bubbles: true }))
    })
    assert.match(second.container.textContent ?? "", /501 \/ 500文字/)
    const submit = [...second.container.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent?.includes("この内容でBotに依頼する"))!
    assert.equal(submit.disabled, true)
    assert.equal(second.calls.some(c => c.method === "POST" && c.path === "/api/v1/bot/requests"), false)
  } finally { await second.close() }
})

test("global history groups all targets and opens one conversation without the request composer", async t => {
  assigneeEntry(t)
  const other = "55555555-5555-4555-8555-555555555555"
  globalThis.__botOverview = {requests:[item("Taskの調査",{source_id:"1",conversation_id:requestId,state:"completed"}), item("資料の確認",{id:other,source_kind:"document",source_id:"2",source_href:"/documents/2",conversation_id:other})],truncated:true}
  t.after(()=>{delete globalThis.__botOverview})
  const ui=await mount(dock(),{conversations:true,threadRows:[item("Taskの調査",{source_id:"1",conversation_id:requestId,state:"completed",result_available:true,result_href:"/documents/99",result_text:"調査の返信"})]})
  try {
    await openDock(ui)
    await ui.click("履歴一覧")
    assert.match(ui.container.textContent??"",/Taskの調査/)
    assert.match(ui.container.textContent??"",/資料の確認/)
    assert.match(ui.container.textContent??"",/古い依頼は表示していません/)
    assert.equal([...ui.container.querySelectorAll('textarea')].filter(node => !node.closest('[hidden]')).length,0)
    const row=[...ui.container.querySelectorAll("button")].find(b=>b.textContent.includes("Taskの調査"))!
    await act(async()=>row.click())
    assert.match(ui.container.textContent??"",/調査の返信/)
    assert.doesNotMatch(ui.container.textContent??"",/資料の確認/)
    assert.equal(document.activeElement?.textContent,"依頼・返信")
    await ui.click("履歴一覧に戻る")
    assert.match(ui.container.textContent??"",/資料の確認/)
    assert.ok(document.activeElement?.textContent?.includes("Taskの調査"))
    assert.equal(ui.calls.some(c=>c.method!=="GET"),false)
  } finally {await ui.close()}
})

test("history switching keeps an unsaved request and never posts it", async t=>{
  assigneeEntry(t)
  globalThis.__dockLocation={pathname:"/tasks/1",search:""}
  const ui=await mount(dock())
  try {
    await openDock(ui)
    await enterInstruction(ui.container,"あとで保存する依頼")
    await ui.click("履歴一覧")
    assert.match(ui.container.textContent??"",/依頼の履歴はまだありません/)
    await ui.click("依頼する")
    assert.equal(ui.container.querySelector("textarea")?.value,"あとで保存する依頼")
    assert.equal(ui.calls.some(c=>c.method!=="GET"),false)
  }finally{delete globalThis.__dockLocation;await ui.close()}
})

test("legacy requests stay readable in the global list without a conversation lookup", async t=>{
  assigneeEntry(t)
  globalThis.__botOverview={requests:[item("以前の依頼",{state:"completed",result_href:"/documents/99"})],truncated:false}
  t.after(()=>{delete globalThis.__botOverview})
  const ui=await mount(dock())
  try {
    await openDock(ui)
    await ui.click("履歴一覧")
    const row=[...ui.container.querySelectorAll("button")].find(b=>b.textContent.includes("以前の依頼"))!
    await act(async()=>row.click())
    assert.ok([...ui.container.querySelectorAll("a")].some(a=>a.textContent==="結果を開く"))
    assert.equal(ui.calls.some(c=>new URLSearchParams(c.search).has("conversation_id")),false)
    assert.equal([...ui.container.querySelectorAll("button")].some(b=>b.textContent==="続けて依頼する"),false)
    await ui.click("履歴一覧に戻る")
    assert.equal(ui.calls.some(c=>c.method!=="GET"),false)
  }finally{await ui.close()}
})

test("global follow-up uses the history Document, independently of the visible Task", async t=>{
  setupConversation(t)
  const documentId="55555555-5555-4555-8555-555555555555"
  const turn=item("資料について確認",{id:documentId,source_kind:"document",source_id:"2",source_href:"/documents/2",conversation_id:documentId,state:"completed"})
  globalThis.__botOverview={requests:[turn],truncated:false}
  const ui=await mount(dock(),{conversations:true,threadRows:[turn]})
  try{
    await openDock(ui)
    await ui.click("履歴一覧")
    const row=[...ui.container.querySelectorAll("button")].find(b=>b.textContent.includes("資料について確認"))!
    await act(async()=>row.click())
    await ui.click("続けて依頼する")
    const area=[...ui.container.querySelectorAll("textarea")].at(-1)!
    await act(async()=>{
      Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype,"value")?.set?.call(area,"資料を詳しく")
      area.dispatchEvent(new win.Event("input",{bubbles:true}))
    })
    const radio=[...ui.container.querySelectorAll('input[value="immediate"]')].at(-1)!
    await act(async()=>radio.click())
    const save=[...ui.container.querySelectorAll("button")].filter(b=>b.textContent==="この内容でBotに依頼する").at(-1)!
    await act(async()=>save.click())
    const posts=ui.calls.filter(c=>c.method==="POST"&&c.path==="/api/v1/bot/requests")
    assert.equal(posts.length,1)
    const body=JSON.parse(posts[0].body)
    assert.equal(body.source_kind,"document");assert.equal(body.source_id,"2");assert.equal(body.reply_to_request_id,documentId)
  }finally{await ui.close()}
})

test("unavailable Bot history in the dock links to settings and keeps the Task editor open", async t => {
  assigneeEntry(t)
  const ui = await mount(dock("owner-a", true), { overviewStatus: 404 })
  try {
    await openDock(ui)
    await ui.click("履歴一覧")
    assert.match(ui.container.textContent, /まだ表示できる履歴はありません/)
    assert.doesNotMatch(ui.container.textContent, /取得できませんでした|HTTP 404|見つかりません/)
    assert.equal(ui.container.querySelector('[role="alert"]'), null)
    const link = ui.container.querySelector('a[href="/settings/bots"]')
    assert.ok(link)
    assert.equal(link.target, "_blank")
    assert.match(link.rel, /noopener noreferrer/)
    await act(async () => link.click())
    assert.ok(ui.container.querySelector('[aria-label="タスク詳細"]'))
    assert.equal(ui.container.querySelector('[aria-label="Botに依頼"][role="dialog"]'), null)
    assert.ok(ui.calls.every(c => c.method === "GET"))
  } finally { await ui.close() }
})

test("global history failure can be retried without submitting anything",async t=>{
  assigneeEntry(t)
  const ui=await mount(dock(),{overviewStatus:503})
  try{
    await openDock(ui)
    await ui.click("履歴一覧")
    assert.match(ui.container.textContent??"",/履歴一覧を取得できませんでした/)
    assert.equal(ui.container.querySelector('a[href="/settings/bots"]'), null)
    const before=ui.calls.filter(c=>c.path==="/api/v1/bot/requests"&&!c.search).length
    await ui.click("もう一度試す")
    assert.equal(ui.calls.filter(c=>c.path==="/api/v1/bot/requests"&&!c.search).length,before+1)
    assert.equal(ui.calls.some(c=>c.method!=="GET"),false)
  }finally{await ui.close()}
})


test("reopening the mascot starts in the composer and retains the unsaved request", async t => {
  assigneeEntry(t)
  globalThis.__dockLocation = { pathname: "/tasks/1", search: "" }
  t.after(() => { delete globalThis.__dockLocation })
  const ui = await mount(dock())
  try {
    await openDock(ui)
    await enterInstruction(ui.container, "開き直しても残す依頼")
    await ui.click("履歴一覧")
    await act(async () => ui.container.querySelector<HTMLButtonElement>('button[aria-label="閉じる"]')!.click())
    await openDock(ui)
    const compose = [...ui.container.querySelectorAll("button")].find(button => button.textContent === "依頼する")!
    assert.equal(compose.getAttribute("aria-pressed"), "true")
    const input = ui.container.querySelector("textarea")!
    assert.equal(input.closest("[hidden]"), null)
    assert.equal(input.value, "開き直しても残す依頼")
    assert.equal(ui.calls.some(call => call.method !== "GET"), false)
  } finally { await ui.close() }
})

test("history uses the same non-JST device timezone as deadline input", async t => {
  assigneeEntry(t)
  const previousTZ = process.env.TZ
  process.env.TZ = "America/Los_Angeles"
  const due = completionDeadline("2026-12-04T19:00", "2026-12-06T00:00:00Z", undefined, Date.parse("2026-12-05T00:00:00Z"))
  assert.equal(due, "2026-12-05T03:00:00.000Z")
  globalThis.__botOverview = { requests: [item("端末時刻で確認する依頼", { created_at: "2026-12-05T00:00:00Z", due_at: due })], truncated: false }
  t.after(() => {
    if (previousTZ === undefined) delete process.env.TZ
    else process.env.TZ = previousTZ
    delete globalThis.__botOverview
  })
  const ui = await mount(dock())
  try {
    await openDock(ui)
    await ui.click("履歴一覧")
    assert.match(ui.container.textContent ?? "", /12\/4 16:00/)
    assert.match(ui.container.textContent ?? "", /完了希望 12\/4 19:00/)
    const row = [...ui.container.querySelectorAll("button")].find(button => button.textContent.includes("端末時刻で確認する依頼"))!
    await act(async () => row.click())
    assert.match(ui.container.textContent ?? "", /あなたの依頼 · 12\/4 16:00/)
    assert.match(ui.container.textContent ?? "", /完了希望: 12\/4 19:00/)
  } finally { await ui.close() }
})

for (const owner of [null, "owner-a"]) test(`calendar mascot uses the selected day with Bot owner ${owner}`, async t => {
  globalThis.__dockLocation = { pathname: "/calendar", search: "?date=2026-12-01" }
  t.after(() => { delete globalThis.__dockLocation; delete globalThis.__dockDestination })
  const ui = await mount(createElement(BotRequestDockProvider, { owner }, createElement(CreateFab, { allowCreateActions: false, calendarDay: "2026-12-24" })))
  try {
    const trigger = ui.container.querySelector<HTMLButtonElement>('[data-create-fab] button[aria-haspopup="menu"]')!
    for (const [label, path] of [["予定を追加", "/calendar/events/new"], ["Meet調整", "/calendar/meet/new"]]) {
      await act(async () => trigger.click())
      const labels = [...ui.container.querySelectorAll('[role="menuitem"]')].map(item => item.textContent)
      assert.deepEqual(labels, [...(owner ? ["Botに頼む"] : []), "予定を追加", "Meet調整"])
      await ui.click(label)
      assert.equal(globalThis.__dockDestination, path + "?date=2026-12-24")
      assert.equal(trigger.getAttribute("aria-expanded"), "false")
    }
  } finally { await ui.close() }
})

test("ゲストのカレンダーは選択日の作成先をログイン後に引き継ぎ、プロジェクトには個人用の操作を出さない", async t => {
  globalThis.__dockLocation = { pathname: "/calendar", search: "?date=2026-12-01" }
  t.after(() => { delete globalThis.__dockLocation; delete globalThis.__dockDestination })
  const calendar = (projectId?: string) => createElement(GuestGateProvider, { isGuest: true },
    createElement(BotRequestDockProvider, { owner: null },
      createElement(CalendarClient, { initialDate: "2026-12-24", projectId })))
  const ui = await mount(calendar())
  try {
    const trigger = ui.container.querySelector<HTMLButtonElement>('[data-create-fab] button[aria-haspopup="menu"]')
    assert.ok(trigger)
    assert.ok(!ui.container.querySelector('[aria-label="日付ハブ"]'))
    const desktopJournal = () => ui.container.querySelector('#calendar-view')?.parentElement?.querySelector('a[href^="/journal?date="]')
    assert.equal(desktopJournal()?.getAttribute("href"), "/journal?date=2026-12-24")
    assert.match(desktopJournal()?.textContent ?? "", /12月24日.*ジャーナル/)
    for (const [label, path] of [["予定を追加", "/calendar/events/new"], ["Meet調整", "/calendar/meet/new"]]) {
      await act(async () => trigger.click())
      assert.equal(ui.container.querySelectorAll('[role="menuitem"]').length, 2)
      await ui.click(label)
      const destination = new URL(globalThis.__dockDestination, win.location.origin)
      assert.equal(destination.pathname, "/login")
      assert.equal(destination.searchParams.get("next"), path + "?date=2026-12-24")
    }
    const next = ui.container.querySelector<HTMLButtonElement>('button[aria-label="次へ"]')
    assert.ok(next)
    await act(async () => next.click())
    assert.equal(desktopJournal()?.getAttribute("href"), "/journal?date=2027-01-24")
    await ui.render(calendar("8"))
    assert.equal(desktopJournal(), null)
    assert.equal(ui.container.querySelector("[data-create-fab]"), null)
    assert.ok(ui.calls.every(call => call.method === "GET"))
  } finally { await ui.close() }
})

const originalNote = "短くまとめて\n参考資料：[前稿]のみ参照可。他の資料は使わない"
const correction = "やり直し：短く。前稿以外は読まない"
const clippedPrefix = correction + "\n\n"
const clipped = clippedPrefix + "x".repeat(4093 - new TextEncoder().encode(clippedPrefix).length)
for (const [scenario, stored, expected, missingMode] of [
  ["overnight", appendOvernightNote(OVERNIGHT_INSTRUCTION, originalNote), originalNote],
  ["redo of a regular request", correction + "\n\n" + originalNote, correction + "\n\n" + originalNote],
  ["redo of an overnight request", correction + "\n\n" + appendOvernightNote(OVERNIGHT_INSTRUCTION, originalNote), correction + "\n\n" + originalNote],
  ["multiple corrections on the old template", correction + "\n\n冒頭も修正\n\n" + appendOvernightNote(LEGACY_OVERNIGHT_INSTRUCTION, originalNote), correction + "\n\n冒頭も修正\n\n" + originalNote],
  ["a regular prompt with a similar heading", correction + "\n\n【朝までの制作パック】前稿以外は読まない", correction + "\n\n【朝までの制作パック】前稿以外は読まない"],
  ["multiple correction paragraphs with a lookalike heading", correction + "\n\n【朝までの制作パック】他の資料は禁止\n\n原文を使う", correction + "\n\n【朝までの制作パック】他の資料は禁止\n\n原文を使う"],
  ["legacy redo switched to overnight", correction + "\n\n" + originalNote, correction + "\n\n" + originalNote, true],
  ["empty legacy instructions", "", null, true],
  ["incomplete redo", correction, null],
  ["clipped legacy redo", clipped, null],
  ["unknown overnight format", "参照条件を忘れずに", null],
] as const) test(`global history reissues ${scenario} to the chosen connection without forwarding the old conversation`, async t => {
  setupConversation(t)
  overnightFlag(t, "true")
  const turn = item(expected === null ? stored : stored + "\n参考資料：[私有資料](/documents/1) ", {
    conversation_id: requestId, connection_id: crypto.randomUUID(), connection_disconnected: true,
    ...(missingMode ? {} : { request_mode: "overnight" }),
  })
  globalThis.__botOverview = { requests: [turn], truncated: false }
  const overnight = queueOf(0)
  const ui = await mount(dock(), { conversations: true, overnight, threadRows: [turn] })
  try {
    await openDock(ui)
    await ui.click("履歴一覧")
    const row = [...ui.container.querySelectorAll("button")].find(b => b.textContent.includes("接続切れ"))
    await act(async () => row.click())
    await ui.click("出し直す")
    const select = [...ui.container.querySelectorAll('select[name="task_bot"]')].at(-1)
    assert.equal(select.value, "")
    const id = overnight.queues[0].connection_id
    await act(async () => { select.value = id; select.dispatchEvent(new win.Event("change", { bubbles: true })) })
    assert.equal(ui.calls.some(c => c.method !== "GET"), false)
    const save = [...ui.container.querySelectorAll("button")].filter(b => b.textContent === "この内容でBotに依頼する").at(-1)
    const form = save.closest("form")!
    if (missingMode) await selectMode({container: form}, "overnight")
    const revised = "短く。前稿以外は読まない"
    if (expected === null) {
      assert.equal(form.querySelector("textarea").value, stored)
      assert.equal(save.disabled, true)
      assert.match(form.textContent, /修正指示/)
      await act(async () => form.dispatchEvent(new win.Event("submit", {bubbles:true, cancelable:true})))
      assert.ok(ui.calls.every(c => c.method === "GET"))
      await enterInstruction(form, "")
      assert.equal(save.disabled, true)
      await enterInstruction(form, revised)
    } else {
      assert.equal(form.querySelector("textarea").value, expected)
    }
    assert.equal(save.disabled, false)
    await act(async () => save.click())
    const writes = ui.calls.filter(c => c.method !== "GET")
    assert.deepEqual(writes.map(c => c.path), ["/api/v1/bot/requests"])
    const body = JSON.parse(writes[0].body)
    assert.equal(body.connection_id, id)
    assert.equal(body.request_mode, "overnight")
    assert.equal(body.overnight_note, expected ?? revised)
    assert.equal(body.reference_document_ids, undefined)
    assert.equal(body.instruction, undefined)
    assert.equal(body.reply_to_request_id, undefined)
  } finally { await ui.close() }
})

for (const mode of ["deadline", "overnight"]) test(`${mode} preserves reference limits and asks to fix ambiguous lines before sending`, async t => {
  setupConversation(t)
  overnightFlag(t, "true")
  const ui = await mount(dock(), { conversations: true, overnight: queueOf(0) })
  try {
    await openDock(ui)
    if (mode === "overnight") await selectMode(ui, "overnight")
    else await enterDeadline(ui, localDeadlineValue(new Date(Date.now() + 86400000).toISOString()))
    const submit = () => ui.container.querySelector<HTMLButtonElement>('button[type="submit"]')!
    for (const line of ["参考資料：[前稿]", "参考資料：[旧稿](/docu", "参考資料：[前稿](/documents/3)だけ使用"]) {
      await enterInstruction(ui.container, "要約して\n" + line)
      assert.equal(submit().disabled, true)
      assert.match(ui.container.textContent!, /参照条件を文章で/)
      await act(async () => submit().closest("form")!.dispatchEvent(new win.Event("submit", {bubbles:true, cancelable:true})))
      assert.ok(ui.calls.every(call => call.method === "GET"))
    }
    const prompt = "要約して\n参考資料：[前稿]のみ参照可。他の資料は使わない"
    await enterInstruction(ui.container, prompt)
    assert.equal(submit().disabled, false)
    assert.doesNotMatch(ui.container.textContent!, /参照条件を文章で/)
    await ui.click("この内容でBotに依頼する")
    const body = JSON.parse(ui.calls.find(call => call.method === "POST")!.body)
    assert.equal(mode === "overnight" ? body.overnight_note : body.instruction, prompt)
    assert.equal(body.reference_document_ids, undefined)
  } finally { await ui.close() }
})
