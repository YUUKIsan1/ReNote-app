import assert from "node:assert/strict"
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
const dir = mkdtempSync(join(tmpdir(), "renote-bot-request-owner-"))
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
  absWorkingDir: frontend,
  outfile,
  platform: "node",
  format: "cjs",
  bundle: true,
  logLevel: "silent",
  stdin: {
    contents: `export { act, createElement } from "react"; export { createRoot } from "react-dom/client"; export { BotConnectionsPanel } from "./src/components/bot/BotConnectionsPanel"; export { BotRequestPanel } from "./src/components/bot/BotRequestPanel"; import React from "react"; import {BotRequestPanel} from "./src/components/bot/BotRequestPanel"; import {BotRequestSourceStateContext} from "./src/components/bot/BotRequestSourceStateContext"; export function SourceReadyPanel({documentId,revision,blockedReason}){return <BotRequestSourceStateContext.Provider value={{revision,blockedReason}}><BotRequestPanel sourceKind="document" sourceId={documentId}/></BotRequestSourceStateContext.Provider>}; export { BotRequestPendingGuide } from "./src/components/bot/BotRequestPendingGuide"; export { BotConversationHistory } from "./src/components/bot/BotConversationHistory"; export { CONNECTION_EXPIRY_NOTICE_DAYS } from "./src/lib/bot/contracts";`,
    resolveDir: frontend,
    loader: "tsx",
  },
  plugins: [{
    name: "owner-boundaries",
    setup(bundle) {
      bundle.onResolve({ filter: /^(?:react|react-dom)(?:\/.*)?$/ }, args => ({ path: requireFrontend.resolve(args.path), external: true }))
      bundle.onResolve({ filter: /^(?:next\/link|@\/lib\/supabase\/client|@\/lib\/auth\/sign-out-client|@\/components\/common\/ConfirmDialogProvider)$/ }, args => ({ path: args.path, namespace: "mock" }))
      bundle.onLoad({ filter: /.*/, namespace: "mock" }, args => ({
        contents: args.path === "next/link"
          ? `import React from "react"; export default function Link({ children, prefetch, ...props }) { return React.createElement("a", props, children); }`
          : args.path.endsWith("supabase/client")
            ? `export const createSupabaseBrowserClient=()=>globalThis.__botOwner.client;`
            : args.path.endsWith("sign-out-client")
              ? `export const signOutAndRedirect=async()=>{};`
              : `export const useConfirmDialog=()=>async()=>false;`,
        loader: "js",
      }))
    },
  }],
})

const win = new Window({ url: "https://app.example/settings/bots" })
for (const name of ["window", "document", "navigator", "HTMLElement", "Event", "MouseEvent"]) {
  Object.defineProperty(globalThis, name, { configurable: true, value: name === "window" ? win : win[name] })
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true
after(() => win.happyDOM.close())

const { act, createElement, createRoot, BotConnectionsPanel, BotRequestPanel, SourceReadyPanel, BotRequestPendingGuide, BotConversationHistory, CONNECTION_EXPIRY_NOTICE_DAYS } = createRequire(import.meta.url)(outfile)
const requestId = "33333333-3333-4333-8333-333333333333"

function item(instruction: string, patch: Record<string, unknown> = {}) {
  return {
    id: requestId,
    source_kind: "task",
    source_href: "/tasks/1",
    operation: "create_document_draft",
    state: "pending",
    instruction,
    result_href: null,
    wake_state: "reserved",
    created_at: "2026-11-07T00:00:00.000Z",
    expires_at: "2099-01-01T00:00:00.000Z",
    ...patch,
  }
}

function connection(patch: Record<string, unknown> = {}) {
  return {
    id: "22222222-2222-4222-8222-222222222222",
    client_id: "fixture",
    client_name: "QA",
    redirect_host: "client.example",
    scopes: ["bot_requests:read"],
    authorized_at: "2026-01-01T00:00:00.000Z",
    expires_at: new Date(Date.now() + 30 * 86400000).toISOString(),
    revoked_at: null,
    status: "active",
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

async function mount(element: unknown, { usageLimited = false, usageDay = undefined as string | undefined, checkReply = false, holdSave = false, holdCancel = false, holdOwnerA = false, rejectBinding = false, bindingNetworkError = false, bindingError = null as {status:number;code:string} | null, holdBinding = false, pendingElsewhere = "", revealHistoryOnSave = false, assigneesAvailable = true, previewStatus = 200, previewCode = "unavailable", historyStatus = 200, previewBytes = 0, taskBodySupported = true, previewConnections = undefined as Record<string, unknown>[] | undefined, previewConnectionsByOwner = undefined as Record<string, Record<string, unknown>[]> | undefined, savedWake = "reserved", saveError = undefined as { status: number; code: string; message: string } | undefined } = {}) {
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
    if (path === "/api/v1/bot/passkeys") return json({ bootstrapped: false, keys: [], can_add: true, recovery_available: false })
    if (path === "/api/v1/bot/connections") { const body={connections:globalThis.__botConnections??[],truncated:false}; return holdOwnerA&&!auth.includes("token-b")?new Promise(resolve=>held.push(()=>resolve(json(body)))):json(body) }
    if (path === "/api/v1/bot/requests/preview" || path === "/api/v1/bot/requests/assignees" && method === "GET") {
      if (previewStatus !== 200) return Response.json({ error: { code: previewCode, message: "見つかりません。" } }, { status: previewStatus })
      const owner = auth.includes("token-b") ? "b" : "a"
      const body = {
        version: globalThis.__sheetPreviewVersion ?? "1:2026-01-01T00:00:00.000000Z",
        title_preview: owner === "b" ? "Bの対象" : "Aの対象",
        attachment_bytes: previewBytes,
        ...(taskBodySupported ? { task_body_supported: true, task_body_attachment_bytes: previewBytes } : {}),
        attachment_limit: 16384,
        ...(checkReply ? {request_options:{enabled:true,min_due_at:new Date(Date.now()+3600000).toISOString(),recommended_due_at:new Date(Date.now()+7200000).toISOString(),max_due_at:new Date(Date.now()+86400000).toISOString()}} : {}),
        status: "pending",
        connections: previewConnectionsByOwner?.[owner] ?? previewConnections ?? [{ id: "22222222-2222-4222-8222-222222222222", client_name: "QA", redirect_host: "client.example", can_draft: true, can_status: false, can_wake: globalThis.__botAssignees?.find(a => a.connection_id === "22222222-2222-4222-8222-222222222222")?.can_wake ?? false }],
        ...(assigneesAvailable ? { assignees: globalThis.__botAssignees ?? [{ slot: "muse", label: "Muse", connection_id: "22222222-2222-4222-8222-222222222222", client_name: "QA", redirect_host: "client.example", can_draft: previewConnections?.[0]?.can_draft ?? true, can_status: false, can_wake: false }] } : {}),
      }
      if (owner === "a" && holdOwnerA) return new Promise(resolve => held.push(() => resolve(json(body))))
      return json(body)
    }
    if (path === "/api/v1/bot/requests" && method === "GET") {
      const instruction = auth.includes("token-b") ? "Bの依頼文" : "Aの依頼文"
      if (parsed.searchParams.has("conversation_id")) {
        const thread = globalThis.__botHistoryPatch
        const matches = thread?.conversation_id === parsed.searchParams.get("conversation_id")
        return json({ requests: matches ? [item(instruction, thread)] : [], truncated: false })
      }
      const sourceKind = parsed.searchParams.get("source_kind")
      if (historyStatus === 404) return Response.json({ error: { code: "not_found", message: "見つかりません。" } }, { status: 404 })
      const matches = (sourceKind === "task" || sourceKind === "document" && revealHistoryOnSave) && ["1", "2"].includes(parsed.searchParams.get("source_id") ?? "") && !(revealHistoryOnSave && !globalThis.__botHistoryReady)
      const body = globalThis.__botTaskHistoryPage ?? { requests: matches ? [item(instruction, { source_kind: sourceKind, source_href: `/${sourceKind}s/${parsed.searchParams.get("source_id")}`, ...globalThis.__botHistoryPatch ?? {} })] : [], truncated: false }
      if (!auth.includes("token-b") && holdOwnerA) return new Promise(resolve => held.push(() => resolve(json(body))))
      return json(body)
    }
    if (path === "/api/v1/bot/requests" && method === "POST") {
      if (saveError) return new Response(JSON.stringify({ error: { code: saveError.code, message: saveError.message } }), { status: saveError.status, headers: { "content-type": "application/json" } })
      if (pendingElsewhere) return new Response(JSON.stringify({ error: { code: "pending_request_exists", message: "この接続には未処理の依頼があります。", details: { source_href: pendingElsewhere } } }), { status: 409, headers: { "content-type": "application/json" } })
      globalThis.__botHistoryReady = true
      const result = { ...(usageLimited ? {usage_limited:true, usage_day:usageDay} : {}), request: { id: requestId, state: "pending", source_href: "/tasks/1", result_href: null }, wake: savedWake, replayed: false }
      return holdSave ? new Promise(resolve => heldSaves.push(() => resolve(json(result)))) : json(result)
    }
    if (path === "/api/v1/bot/requests/assignees" && method === "PUT") {
      if (bindingNetworkError) throw new TypeError("fixture network failure")
      if (bindingError) return new Response(JSON.stringify({error:{code:bindingError.code,message:"固定を変更できません"}}),{status:bindingError.status,headers:{"content-type":"application/json"}})
      if (holdBinding && auth.includes("token-a")) return new Promise(resolve => held.push(() => resolve(json({route:{}}))))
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
    setHistoryStatus: (status: number) => { historyStatus = status },
    holdA: (value: boolean) => { holdOwnerA = value },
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

test("bot settings does not fetch requests or show their history", async () => {
  const ui = await mount(createElement(BotConnectionsPanel))
  try {
    assert.doesNotMatch(ui.container.textContent ?? "", /Aの依頼文|依頼の履歴|この項目への依頼/)
    assert.equal(ui.calls.some(call => call.path === "/api/v1/bot/requests" && call.search === ""), false)
  } finally { await ui.close() }
})

function visibleNodes(container: HTMLElement, selector: string) {
  return [...container.querySelectorAll(selector)].filter(node => !node.closest("[hidden]"))
}

function visibleText(container: HTMLElement) {
  const clone = container.cloneNode(true) as HTMLElement
  clone.querySelectorAll("[hidden]").forEach(node => node.remove())
  return clone.textContent ?? ""
}

for (const sourceKind of ["task", "document"] as const) test(`${sourceKind}: item history stops voice input and ignores late recognition`, async t => {
  const instances: RecognitionFixture[] = []
  class RecognitionFixture {
    lang = ""; interimResults = false; continuous = false
    onresult: ((event: unknown) => void) | null = null
    onerror: ((event: unknown) => void) | null = null
    onend: (() => void) | null = null
    aborts = 0
    constructor() { instances.push(this) }
    start() {}
    stop() { this.onend?.() }
    abort() { this.aborts++; this.onend?.() }
    result(text: string) { this.onresult?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: text } }] }) }
  }
  Object.defineProperty(win, "SpeechRecognition", { configurable: true, value: RecognitionFixture })
  t.after(() => { delete win.SpeechRecognition })
  const ui = await mount(createElement(BotRequestPanel, { sourceKind, sourceId: "1", status: "pending" }))
  try {
    await ui.click("Botに頼む")
    await enterInstruction(ui.container, "履歴を見ても保持する指示")
    const mic = ui.container.querySelector<HTMLButtonElement>('button[aria-label="音声で指示を入力"]')!
    assert.ok(mic)
    assert.equal(instances.length, 0)
    await act(async () => mic.click())
    assert.equal(instances.length, 1)
    const recognition = instances[0]
    await act(async () => recognition.result("確定した音声"))
    const expected = "履歴を見ても保持する指示\n\n確定した音声"
    assert.equal(ui.container.querySelector("textarea")!.value, expected)
    await ui.click("履歴一覧")
    assert.equal(recognition.aborts, 1)
    await act(async () => recognition.result("非表示後の遅延文字"))
    assert.equal(ui.container.querySelector("textarea")!.value, expected)
    await ui.click("依頼する")
    assert.equal(ui.container.querySelector("textarea")!.value, expected)
    assert.equal(mic.disabled, false)
    assert.equal(mic.getAttribute("aria-pressed"), "false")
    assert.equal(ui.calls.some(call => call.method === "POST"), false)
  } finally { await ui.close() }
})

test("item history stays in its own view instead of continuing under the request", async () => {
  const ui = await mount(createElement(BotRequestPanel, { sourceKind: "task", sourceId: "1", status: "pending" }))
  try {
    const requestPressed = [...ui.container.querySelectorAll("button")].find(node => node.textContent === "依頼する")
    const historyPressed = [...ui.container.querySelectorAll("button")].find(node => node.textContent === "履歴一覧")
    assert.equal(requestPressed?.getAttribute("aria-pressed"), "true")
    assert.equal(historyPressed?.getAttribute("aria-pressed"), "false")
    assert.match(visibleText(ui.container), /Botに頼む/)
    assert.doesNotMatch(visibleText(ui.container), /未処理の依頼があります|依頼の履歴|Aの依頼文/)
    await ui.click("履歴一覧")
    assert.equal(requestPressed?.getAttribute("aria-pressed"), "false")
    assert.equal(historyPressed?.getAttribute("aria-pressed"), "true")
    assert.match(visibleText(ui.container), /未処理の依頼があります/)
    assert.doesNotMatch(visibleText(ui.container), /Botに頼む|Aの依頼文/)
    await ui.click("依頼の履歴")
    assert.match(visibleText(ui.container), /Aの依頼文/)
    await ui.click("依頼する")
    assert.match(visibleText(ui.container), /Botに頼む/)
    assert.doesNotMatch(visibleText(ui.container), /Aの依頼文|未処理の依頼があります/)
  } finally { await ui.close() }
})

for (const sourceKind of ["task", "document"]) for (const conversation of [false, true]) test(`${sourceKind}: history keeps its guide with the form open (conversation=${conversation})`, async () => {

  globalThis.__botHistoryReady = true
  if (conversation) globalThis.__botHistoryPatch = { conversation_id: requestId }
  const ui = await mount(createElement(BotRequestPanel, { sourceKind, sourceId: "1", status: "pending" }), { revealHistoryOnSave: sourceKind === "document" })
  try {
    await ui.click("Botに頼む")
    await enterInstruction(ui.container, "切り替えても残す依頼文")
    assert.doesNotMatch(visibleText(ui.container), /自動通知の受付は確認できていません/)
    assert.doesNotMatch(visibleText(ui.container), /コピー|未処理の依頼を開く/)
    await ui.click("履歴一覧")
    assert.match(visibleText(ui.container), conversation ? /Aの依頼文/ : /未処理の依頼があります/)
    assert.match(visibleText(ui.container), /自動通知の受付は確認できていません/)
    assert.doesNotMatch(visibleText(ui.container), /コピー|未処理の依頼を開く/)
    assert.doesNotMatch(visibleText(ui.container), /Botに頼む/)
    await ui.click("依頼する")
    assert.equal(ui.container.querySelector("textarea").value, "切り替えても残す依頼文")
    await ui.click("履歴一覧")
    assert.match(visibleText(ui.container), /自動通知の受付は確認できていません/)
    assert.doesNotMatch(visibleText(ui.container), /コピー|未処理の依頼を開く/)
    assert.equal(ui.calls.some(c => c.method !== "GET"), false)
  } finally { await ui.close(); delete globalThis.__botHistoryReady; delete globalThis.__botHistoryPatch }
})

test("conversation history is listed only from the history view", async () => {
  globalThis.__botHistoryPatch = { conversation_id: requestId }
  const ui = await mount(createElement(BotRequestPanel, { sourceKind: "task", sourceId: "1", status: "pending" }))
  try {
    assert.match(visibleText(ui.container), /Botに頼む/)
    assert.doesNotMatch(visibleText(ui.container), /Aの依頼文|依頼の履歴/)
    await ui.click("履歴一覧")
    assert.match(visibleText(ui.container), /依頼の履歴/)
    assert.match(visibleText(ui.container), /Aの依頼文/)
    assert.doesNotMatch(visibleText(ui.container), /Botに頼む/)
  } finally { await ui.close(); delete globalThis.__botHistoryPatch }
})

test("request history looks different while it is open and keeps aria-expanded in step", async () => {
  const ui = await mount(createElement(BotRequestPanel, { sourceKind: "task", sourceId: "1", status: "pending" }))
  try {
    const closed = [...ui.container.querySelectorAll("button")].find(node => node.textContent === "依頼の履歴")
    assert.ok(closed)
    const closedClass = closed.className
    assert.equal(closed.getAttribute("aria-expanded"), "false")
    assert.equal(closedClass.includes("border-brand"), false)
    assert.doesNotMatch(ui.container.textContent ?? "", /Aの依頼文/)
    await ui.click("依頼の履歴")
    const opened = [...ui.container.querySelectorAll("button")].find(node => node.textContent === "履歴を閉じる")
    assert.ok(opened)
    assert.equal(opened.getAttribute("aria-expanded"), "true")
    assert.equal(opened.className.includes("border-brand"), true)
    assert.notEqual(opened.className, closedClass)
    assert.match(ui.container.textContent ?? "", /Aの依頼文/)
    await ui.click("履歴を閉じる")
    const again = [...ui.container.querySelectorAll("button")].find(node => node.textContent === "依頼の履歴")
    assert.ok(again)
    assert.equal(again.getAttribute("aria-expanded"), "false")
    assert.equal(again.className, closedClass)
    assert.doesNotMatch(ui.container.textContent ?? "", /Aの依頼文/)
  } finally { await ui.close() }
})

test("history follows the verified owner even when the cached session is the previous account", async () => {
  const ui = await mount(createElement(BotRequestPanel, { sourceKind: "task", sourceId: "1", status: "pending" }))
  try {
    assert.match(ui.container.textContent ?? "", /Botに頼む/)
    assert.match(ui.container.textContent ?? "", /未処理の依頼があります/)
    assert.doesNotMatch(ui.container.textContent ?? "", /Aの依頼文/)
    await ui.click("依頼の履歴")
    assert.match(ui.container.textContent ?? "", /Aの依頼文/)
    const before = ui.calls.length
    await ui.switchToB()
    assert.doesNotMatch(ui.container.textContent ?? "", /Aの依頼文/)
    await ui.click("依頼の履歴")
    assert.match(ui.container.textContent ?? "", /Bの依頼文/)
    assert.doesNotMatch(ui.container.textContent ?? "", /Aの依頼文/)
    const listed = ui.calls.slice(before).filter(call => call.path === "/api/v1/bot/requests" && call.method === "GET")
    assert.ok(listed.length > 0)
    assert.ok(listed.every(call => call.auth === "Bearer token-b" && call.search.includes("source_kind=task") && call.search.includes("source_id=1")))
    await ui.click("取り消す")
    const cancel = ui.calls.find(call => call.path.endsWith("/cancel"))
    assert.equal(cancel?.auth, "Bearer token-b")
  } finally { await ui.close() }
})

test("a late history response from the previous account is discarded", async () => {
  const ui = await mount(createElement(BotRequestPanel, { sourceKind: "task", sourceId: "1", status: "pending" }), { holdOwnerA: true })
  try {
    await ui.switchToB()
    await ui.click("依頼の履歴")
    assert.match(ui.container.textContent ?? "", /Bの依頼文/)
    await ui.releaseA()
    assert.match(ui.container.textContent ?? "", /Bの依頼文/)
    assert.doesNotMatch(ui.container.textContent ?? "", /Aの依頼文/)
  } finally { await ui.close() }
})

test("another item does not show this task's request", async () => {
  const ui = await mount(createElement(BotRequestPanel, { sourceKind: "task", sourceId: "9", status: "pending" }))
  try {
    assert.match(ui.container.textContent ?? "", /Botに頼む/)
    assert.match(ui.container.textContent ?? "", /この項目への依頼はまだありません/)
    assert.doesNotMatch(ui.container.textContent ?? "", /Aの依頼文|依頼の履歴/)
  } finally { await ui.close() }
})

test("pending save error retains the instruction without a link to another item", async () => {
  const ui = await mount(createElement(BotRequestPanel, { sourceKind: "task", sourceId: "1", status: "pending" }), { pendingElsewhere: "/tasks/9" })
  try {
    await ui.click("Botに頼む")
    const area = ui.container.querySelector("textarea")
    assert.ok(area)
    await act(async () => {
      Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value")?.set?.call(area, "別の依頼")
      area.dispatchEvent(new win.Event("input", { bubbles: true }))
    })
    await ui.click("この内容でBotに依頼する")
    assert.match(ui.container.querySelector('[role="alert"]')?.textContent ?? "", /前の依頼が完了してから/)
    assert.equal(ui.container.querySelector('a[href="/tasks/9"]'), null)
    assert.equal(ui.container.querySelector("textarea")?.value, "別の依頼")
    assert.doesNotMatch(ui.container.textContent ?? "", /依頼を保存しました/)
  } finally { await ui.close() }
})

test("saving a request refreshes its history and does not link back to the open item", async () => {
  globalThis.__botHistoryReady = false
  const ui = await mount(createElement(BotRequestPanel, { sourceKind: "task", sourceId: "1", status: "pending" }), { revealHistoryOnSave: true })
  try {
    assert.match(ui.container.textContent ?? "", /この項目への依頼はまだありません/)
    await ui.click("Botに頼む")
    const area = ui.container.querySelector("textarea")
    assert.ok(area)
    await act(async () => {
      Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value")?.set?.call(area, "下書きを作る")
      area.dispatchEvent(new win.Event("input", { bubbles: true }))
    })
    await ui.click("この内容でBotに依頼する")
    assert.match(ui.container.textContent ?? "", /依頼を保存しました/)
    assert.match(ui.container.textContent ?? "", /未処理の依頼があります/)
    assert.ok([...ui.container.querySelectorAll("button")].some(node => node.textContent === "取り消す"))
    assert.equal([...ui.container.querySelectorAll("a")].some(node => node.textContent === "対象を開く"), false)
  } finally {
    await ui.close()
    delete globalThis.__botHistoryReady
  }
})

test("a past-due request is shown as expired and cannot be cancelled or resent from the item", async () => {
  globalThis.__botHistoryPatch = { connection_disconnected: true, expires_at: "2020-01-01T00:00:00.000Z" }
  const ui = await mount(createElement(BotRequestPanel, { sourceKind: "task", sourceId: "1", status: "pending" }))
  try {
    assert.match(ui.container.textContent ?? "", /最新の依頼: 期限切れ/)
    assert.doesNotMatch(ui.container.textContent ?? "", /接続切れ|出し直す/)
    assert.doesNotMatch(ui.container.textContent ?? "", /未処理の依頼があります/)
    await ui.click("依頼の履歴")
    assert.match(ui.container.textContent ?? "", /期限切れ/)
    assert.equal([...ui.container.querySelectorAll("button")].some(node => node.textContent === "取り消す" || node.textContent === "起動を再送する"), false)
    assert.match(ui.container.textContent ?? "", /Aの依頼文/)
  } finally {
    await ui.close()
    delete globalThis.__botHistoryPatch
  }
})

test("an invalid assignee links to the bot connection settings", async () => {
  const previous = process.env.NEXT_PUBLIC_BOT_REQUEST_ASSIGNEES_ENABLED
  process.env.NEXT_PUBLIC_BOT_REQUEST_ASSIGNEES_ENABLED = "true"
  globalThis.__botAssignees = [
    { slot: "muse", label: "Muse", connection_id: "44444444-4444-4444-8444-444444444444", connection_stale: true, client_name: "QA", redirect_host: "client.example", can_draft: false, can_status: false, can_wake: false },
  ]
  const ui = await mount(createElement(BotRequestPanel, { sourceKind: "task", sourceId: "1", status: "pending" }), { previewConnections: [] })
  try {
    await ui.click("Botに頼む")
    const link = ui.container.querySelector('a[href="/settings/bots"]')
    assert.equal(link?.getAttribute("href"), "/settings/bots")
    assert.equal(ui.container.querySelectorAll('a[href="/settings/bots"]').length, 1)
    assert.match(ui.container.textContent ?? "", /担当エージェント未設定/)
  } finally {
    await ui.close()
    delete globalThis.__botAssignees
    if (previous === undefined) delete process.env.NEXT_PUBLIC_BOT_REQUEST_ASSIGNEES_ENABLED
    else process.env.NEXT_PUBLIC_BOT_REQUEST_ASSIGNEES_ENABLED = previous
  }
})

test("an expired connection explains how to reconnect without moving requests", async () => {
  globalThis.__botConnections = [connection({ status: "expired", expires_at: "2020-01-01T00:00:00.000Z" })]
  const ui = await mount(createElement(BotConnectionsPanel))
  try {
    assert.match(ui.container.textContent ?? "", /接続しているBotはありません/)
    assert.equal(ui.container.querySelectorAll("article").length, 0)
    await ui.click("過去の接続")
    assert.match(ui.container.textContent ?? "", /接続の有効期限が切れました/)
    assert.match(ui.container.textContent ?? "", /Botアプリから接続し直してください/)
    assert.match(ui.container.textContent ?? "", /依頼画面で使うBotを選んでください/)
    assert.match(ui.container.textContent ?? "", /これまでの依頼は新しい接続へ移りません/)
    assert.equal([...ui.container.querySelectorAll("a")].some(node => node.getAttribute("href") === "#bot-connect-guide"), true)
    assert.doesNotMatch(ui.container.textContent ?? "", /依頼の履歴|未処理の依頼|期限切れ/)
    assert.equal(ui.calls.some(call => call.path === "/api/v1/bot/requests" && call.search === ""), false)
  } finally {
    await ui.close()
    delete globalThis.__botConnections
  }
})

for (const [status, expiresAt, label, reconnect] of [
  ["active", "2020-01-01T00:00:00.000Z", /接続中/, false],
  ["expired", "2100-01-01T00:00:00.000Z", /接続の有効期限が切れました/, true],
  ["revoked", "2020-01-01T00:00:00.000Z", /解除済み/, false],
] as const) test(`the ${status} connection card follows the server when the device clock disagrees`, async () => {
  globalThis.__botConnections = [connection({ status, expires_at: expiresAt })]
  const ui = await mount(createElement(BotConnectionsPanel))
  try {
    if (status !== "active") {
      assert.equal(ui.container.querySelectorAll("article").length, 0)
      await ui.click("過去の接続")
    } else {
      assert.doesNotMatch(ui.container.textContent ?? "", /過去の接続/)
    }
    const card = ui.container.querySelector("article")
    assert.ok(card)
    assert.match(card.textContent ?? "", label)
    assert.equal(card.querySelector('a[href="#bot-connect-guide"]') !== null, reconnect)
    if (!reconnect) assert.doesNotMatch(card.textContent ?? "", /有効期限が切れ|有効期限が近づいています|Botアプリから接続し直してください/)
  } finally {
    await ui.close()
    delete globalThis.__botConnections
  }
})

for (const [days, remaining] of [[1, 3 * 3600000], [7, 86400000], [30, 3 * 86400000], [90, 3 * 86400000]]) {
  test(`a ${days}-day connection stays quiet when created and warns near its own expiry`, async () => {
    const now = Date.now()
    const lifetime = days * 86400000
    let ui
    try {
      globalThis.__botConnections = [connection({ authorized_at: new Date(now).toISOString(), expires_at: new Date(now + lifetime).toISOString() })]
      ui = await mount(createElement(BotConnectionsPanel))
      assert.match(ui.container.querySelector("article")?.textContent ?? "", /接続中/)
      assert.doesNotMatch(ui.container.querySelector("article")?.textContent ?? "", /有効期限が近づいています|有効期限が切れ|接続し直してください/)
      await ui.close()
      ui = undefined

      globalThis.__botConnections = [connection({ authorized_at: new Date(now + remaining - lifetime).toISOString(), expires_at: new Date(now + remaining).toISOString() })]
      ui = await mount(createElement(BotConnectionsPanel))
      assert.match(ui.container.querySelector("article")?.textContent ?? "", /有効期限が近づいています/)
      assert.equal(ui.container.querySelector('article a[href="#bot-connect-guide"]'), null)
    } finally {
      if (ui) await ui.close()
      delete globalThis.__botConnections
    }
  })
}

test("a connection nearing its own expiry shows one quiet notice", async () => {
  const day = 86400000
  globalThis.__botConnections = [connection({ expires_at: new Date(Date.now() + (CONNECTION_EXPIRY_NOTICE_DAYS - 1) * day).toISOString() })]
  const soon = await mount(createElement(BotConnectionsPanel))
  try {
    assert.match(soon.container.textContent ?? "", /接続の有効期限が近づいています/)
    assert.doesNotMatch(soon.container.textContent ?? "", /期限切れ|担当を固定し直してください/)
  } finally { await soon.close() }
  globalThis.__botConnections = [connection({ expires_at: new Date(Date.now() + (CONNECTION_EXPIRY_NOTICE_DAYS + 30) * day).toISOString() })]
  const later = await mount(createElement(BotConnectionsPanel))
  try {
    assert.doesNotMatch(later.container.textContent ?? "", /接続の有効期限が近づいています|接続の有効期限が切れました/)
  } finally {
    await later.close()
    delete globalThis.__botConnections
  }
})

test("creating and previewing a request stays on the account shown after a switch", async () => {
  const ui = await mount(createElement(BotRequestPanel, { sourceKind: "task", sourceId: "1", status: "pending" }), { holdOwnerA: true })
  try {
    await ui.click("Botに頼む")
    await ui.switchToB()
    assert.match(ui.container.textContent ?? "", /Bの対象/)
    await ui.releaseA()
    assert.doesNotMatch(ui.container.textContent ?? "", /Aの対象/)
    const area = ui.container.querySelector("textarea")
    assert.ok(area)
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value")?.set
      setter?.call(area, "下書きを作る")
      area.dispatchEvent(new win.Event("input", { bubbles: true }))
    })
    await ui.click("この内容でBotに依頼する")
    const saved = ui.calls.find(call => call.path === "/api/v1/bot/requests" && call.method === "POST")
    assert.equal(saved?.auth, "Bearer token-b")
    await ui.click("取り消す")
    const cancel = ui.calls.find(call => call.path.endsWith("/cancel"))
    assert.equal(cancel?.auth, "Bearer token-b")
    assert.equal(ui.calls.some(call => call.path.endsWith("/wake")), false)
  } finally { await ui.close() }
})

test("the Task form prefers its available last route without claiming automatic delivery", async () => {
  const previous = process.env.NEXT_PUBLIC_BOT_REQUEST_ASSIGNEES_ENABLED
  process.env.NEXT_PUBLIC_BOT_REQUEST_ASSIGNEES_ENABLED = "true"
  const connectionId = "22222222-2222-4222-8222-222222222222"
  globalThis.__botAssignees = [
    { slot: "grok", label: "Grok Bot", connection_id: null, client_name: null, redirect_host: null, can_draft: false, can_status: false, can_wake: false },
    { slot: "muse", label: "Muse", connection_id: connectionId, client_name: "QA", redirect_host: "client.example", can_draft: true, can_status: false, can_wake: false },
  ]
  const ui = await mount(createElement(BotRequestPanel, { sourceKind: "task", sourceId: "1", status: "pending" }))
  try {
    await ui.click("Botに頼む")
    assert.equal(ui.container.querySelector<HTMLSelectElement>('select[name="task_bot"]')?.value, "22222222-2222-4222-8222-222222222222")
    assert.doesNotMatch(ui.container.textContent ?? "", /Grok Bot/)
    const area = ui.container.querySelector("textarea")!
    await act(async () => {
      Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value")?.set?.call(area, "調査結果の下書きを作る")
      area.dispatchEvent(new win.Event("input", { bubbles: true }))
    })
    await ui.click("この内容でBotに依頼する")
    const post = ui.calls.find(call => call.path === "/api/v1/bot/requests" && call.method === "POST")!
    assert.ok(post)
    assert.equal(Object.hasOwn(JSON.parse(post.body), "assignee_slot"), false)
    assert.equal(JSON.parse(post.body).connection_id, connectionId)
    assert.match(ui.container.textContent ?? "", /依頼を保存しました/)
    assert.doesNotMatch(ui.container.textContent ?? "", /届きました|作業が完了しました/)
  } finally {
    await ui.close()
    delete globalThis.__botAssignees
    if (previous === undefined) delete process.env.NEXT_PUBLIC_BOT_REQUEST_ASSIGNEES_ENABLED
    else process.env.NEXT_PUBLIC_BOT_REQUEST_ASSIGNEES_ENABLED = previous
  }
})

async function enterInstruction(container: HTMLElement, text = "確認用の下書きを作る") {
  const area = container.querySelector("textarea")!
  await act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value")?.set?.call(area, text)
    area.dispatchEvent(new win.Event("input", { bubbles: true }))
  })
}

for (const sourceKind of ["task", "document"]) test(`${sourceKind} request clearly includes its stored snapshot without an optional checkbox`, async () => {
  const ui = await mount(createElement(BotRequestPanel, { sourceKind, sourceId: "1", status: "pending" }), { savedWake: "unconfigured" })
  try {
    await ui.click("Botに頼む")
    assert.match(ui.container.textContent ?? "", /参照するドキュメント・資料/)
    assert.match(ui.container.textContent ?? "", sourceKind === "document" ? /依頼文・タイトル・保存済み本文/ : /保存済みの目的・判断・問題・成果・説明/)
    if (sourceKind === "task") {
      assert.match(ui.container.textContent ?? "", /関連資料と未保存の編集内容は含みません/)
      assert.doesNotMatch(ui.container.textContent ?? "", /タスクの説明文は含みません/)
    }
    assert.equal(ui.container.querySelector('input[type="checkbox"]'), null)
    await enterInstruction(ui.container)
    await ui.click("この内容でBotに依頼する")
    const post = ui.calls.find(c => c.path === "/api/v1/bot/requests" && c.method === "POST")
    assert.equal(JSON.parse(post?.body ?? "{}").include_source_text, true)
    assert.equal(JSON.parse(post?.body ?? "{}").include_task_body, sourceKind === "task" ? true : undefined)
    assert.match(ui.container.textContent ?? "", /結果は「履歴一覧」で確認できます/)
    assert.equal([...ui.container.querySelectorAll("button")].some(b => b.textContent === "確認用の文面をコピー"), false)
    assert.doesNotMatch(ui.container.textContent ?? "", /Bot取得済み|Botが取得しました/)
  } finally { await ui.close() }
})

test("an oversized saved snapshot explains how to fix it before any request is sent", async () => {
  const ui = await mount(createElement(BotRequestPanel, { sourceKind: "document", sourceId: "1" }), { previewBytes: 16385 })
  try {
    await ui.click("Botに頼む")
    await enterInstruction(ui.container)
    assert.match(ui.container.textContent ?? "", /上限を超えています/)
    assert.ok([...ui.container.querySelectorAll("button")].some(b => b.textContent === "対象の内容を再取得"))
    const save = [...ui.container.querySelectorAll("button")].find(b => b.textContent === "この内容でBotに依頼する")!
    assert.equal(save.disabled, true)
    assert.equal(ui.calls.some(c => c.method === "POST"), false)
  } finally { await ui.close() }
})

for (const sourceKind of ["task", "document"]) test(`${sourceKind}: the request form does not fetch or display a pending overview`, async () => {
  const ui = await mount(createElement(BotRequestPanel, { sourceKind, sourceId: "1" }))
  try {
    await ui.click("Botに頼む")
    assert.doesNotMatch(visibleText(ui.container), /未処理|出力形式|トーン/)
    assert.equal(ui.calls.some(c => c.path === "/api/v1/bot/requests" && !c.search), false)
    assert.equal(ui.calls.some(c => c.method !== "GET"), false)
  } finally { await ui.close() }
})

test("connection cards show human states and capabilities with details behind disclosure", async () => {
  globalThis.__botConnections = [connection(), connection({ id: "44444444-4444-4444-8444-444444444444", client_name: "解除済みBot", status: "revoked" })]
  const ui = await mount(createElement(BotConnectionsPanel))
  try {
    const cards = [...ui.container.querySelectorAll("article")]
    assert.match(cards[0].textContent ?? "", /接続中/)
    assert.match(cards[0].textContent ?? "", /できること/)
    assert.match(cards[0].textContent ?? "", /この接続宛ての依頼を読む/)
    assert.equal(cards.length, 1)
    assert.doesNotMatch(ui.container.textContent ?? "", /解除済みBot|未接続/)
    await ui.click("過去の接続")
    assert.match(ui.container.querySelectorAll("article")[1].textContent ?? "", /未接続/)
    assert.ok(cards[0].querySelector("details"))
    assert.equal(cards[0].querySelector("h3")?.textContent, "QA")
    assert.ok((ui.container.textContent ?? "").indexOf("接続中") < (ui.container.textContent ?? "").indexOf("AIアシスタントと接続"))
    assert.doesNotMatch(cards[0].querySelector("h3")?.textContent ?? "", /client\.example|照合コード/)
  } finally { await ui.close(); delete globalThis.__botConnections }
})

test("過去の接続は必要なときだけ表示し、アカウント切替時は閉じる", async t => {
  globalThis.__botConnections = [
    connection({ id: "33333333-3333-4333-8333-333333333333", client_name: "前の接続", status: "expired" }),
    connection(),
    connection({ id: "44444444-4444-4444-8444-444444444444", client_name: "古い接続", status: "revoked" }),
  ]
  t.after(() => { delete globalThis.__botConnections })
  const ui = await mount(createElement(BotConnectionsPanel))
  try {
    const titles = () => [...ui.container.querySelectorAll("article h3")].map(h => h.textContent)
    const toggle = () => [...ui.container.querySelectorAll("button")].find(b => b.textContent === "過去の接続")!
    assert.deepEqual(titles(), ["QA"])
    assert.equal(toggle().getAttribute("aria-expanded"), "false")
    await ui.click("過去の接続")
    assert.equal(toggle().getAttribute("aria-expanded"), "true")
    assert.deepEqual(titles(), ["QA", "前の接続", "古い接続"])
    assert.equal(ui.container.querySelectorAll("article button").length, 1)
    await ui.click("過去の接続")
    assert.deepEqual(titles(), ["QA"])
    await ui.click("過去の接続")
    assert.equal(ui.calls.filter(call => call.path === "/api/v1/bot/connections").length, 1)
    globalThis.__botConnections = [connection({ client_name: "別の利用者の履歴", status: "revoked" })]
    await ui.switchToB()
    assert.equal(toggle().getAttribute("aria-expanded"), "false")
    assert.deepEqual(titles(), [])
    await ui.click("過去の接続")
    assert.deepEqual(titles(), ["別の利用者の履歴"])
  } finally { await ui.close() }
})

test("the snapshot at the exact limit can still be saved", async () => {
  const ui = await mount(createElement(BotRequestPanel, { sourceKind: "document", sourceId: "1" }), { previewBytes: 16384 })
  try {
    await ui.click("Botに頼む")
    await enterInstruction(ui.container)
    await ui.click("この内容でBotに依頼する")
    assert.equal(ui.calls.filter(c => c.path === "/api/v1/bot/requests" && c.method === "POST").length, 1)
  } finally { await ui.close() }
})

test("switching source clears the previous instruction before attaching the new snapshot", async () => {
  const ui = await mount(createElement(BotRequestPanel, { sourceKind: "task", sourceId: "1", status: "pending" }))
  try {
    await ui.click("Botに頼む")
    await enterInstruction(ui.container, "前の対象だけの依頼文")
    await ui.render(createElement(BotRequestPanel, { sourceKind: "document", sourceId: "9" }))
    assert.equal(ui.container.querySelector("textarea")?.value, "")
    assert.equal(ui.calls.some(c => c.method === "POST"), false)
  } finally { await ui.close() }
})

test("a connection with no permitted operation explains why saving is disabled", async () => {
  const ui = await mount(createElement(BotRequestPanel, { sourceKind: "document", sourceId: "1" }), { previewConnections: [{ id: "22222222-2222-4222-8222-222222222222", client_name: "読むだけ", can_draft: false, can_status: false }] })
  try {
    await ui.click("Botに頼む")
    await enterInstruction(ui.container)
    assert.match(ui.container.textContent ?? "", /下書きの作成権限が必要です/)
    assert.equal([...ui.container.querySelectorAll("button")].find(b => b.textContent === "この内容でBotに依頼する")?.disabled, true)
    assert.equal(ui.calls.some(c => c.method === "POST"), false)
  } finally { await ui.close() }
})

test("bot settings do not load the pending overview when the request UI flag is off", async () => {
  const previous = process.env.NEXT_PUBLIC_BOT_REQUESTS_UI_ENABLED
  process.env.NEXT_PUBLIC_BOT_REQUESTS_UI_ENABLED = "false"
  const ui = await mount(createElement(BotConnectionsPanel))
  try {
    assert.equal(ui.calls.some(c => c.path === "/api/v1/bot/requests"), false)
  } finally { await ui.close(); process.env.NEXT_PUBLIC_BOT_REQUESTS_UI_ENABLED = previous }
})

for (const saveError of [
  { status: 429, code: "rate_limited", message: "時間をおいて再試行してください。" },
  { status: 422, code: "request_limit", message: "未処理の依頼が上限です。先に依頼を整理してください。" },
  { status: 400, code: "constructor", message: "入力内容を確認してください。" },
]) test(`unmapped API error ${saveError.code} preserves the server's action guidance`, async () => {
  const ui = await mount(createElement(BotRequestPanel, { sourceKind: "document", sourceId: "1" }), { saveError })
  try {
    await ui.click("Botに頼む")
    await enterInstruction(ui.container, "残しておく依頼文")
    await ui.click("この内容でBotに依頼する")
    assert.ok(ui.container.querySelector('[role="alert"]')?.textContent?.includes(saveError.message))
    assert.equal(ui.container.querySelector("textarea")?.value, "残しておく依頼文")
    assert.equal(ui.calls.filter(c => c.path === "/api/v1/bot/requests" && c.method === "POST").length, 1)
  } finally { await ui.close() }
})

for (const created_by_bot of [true, false, undefined]) test(`request history shows only a boolean Bot-created label (${created_by_bot})`, async () => {
  globalThis.__botHistoryPatch = { created_by_bot, requester_connection_id: "PRIVATE_ORIGIN_ID", client_name: "PRIVATE_ORIGIN_NAME", redirect_host: "PRIVATE_ORIGIN_HOST" }
  const ui = await mount(createElement(BotRequestPanel, { sourceKind: "task", sourceId: "1", status: "pending" }))
  try {
    await ui.click("依頼の履歴")
    assert.equal((ui.container.textContent ?? "").includes("Botが作成"), created_by_bot === true)
    assert.doesNotMatch(ui.container.textContent ?? "", /PRIVATE_ORIGIN/)
  } finally { await ui.close(); delete globalThis.__botHistoryPatch }
})

for (const sourceKind of ["task", "document"]) test(`${sourceKind}: Bot round trip stays on the selected connection and draft operation, then refreshes the result`, async t => {
  globalThis.__botHistoryReady = false
  assigneeEntry(t, { can_status: true, can_wake: true })
  globalThis.__botAssignees.unshift({ ...globalThis.__botAssignees[0], slot: "grok", label: "Grok Bot" })
  const ui = await mount(createElement(BotRequestPanel, { sourceKind, sourceId: "1", status: "pending" }), { savedWake: "rejected", revealHistoryOnSave: true })
  try {
    assert.doesNotMatch(ui.container.querySelector("dl")?.textContent ?? "", /Grok Bot/)
    await ui.click("Botに頼む")
    assert.match(ui.container.textContent ?? "", /QA.*新しい下書きを作る/s)
    assert.equal(Boolean(ui.container.querySelector('select[aria-label="担当エージェント"]')), true)
    assert.doesNotMatch(ui.container.textContent ?? "", /接続を変える|この接続を担当に固定する|作業を未着手・進行中の間で変える|変える状態|Grok Bot|レノ|CoS|Bot用パスキー|接続の詳細/)
    await enterInstruction(ui.container)
    await ui.click("この内容でBotに依頼する")
    const posts = ui.calls.filter(c => c.path === "/api/v1/bot/requests" && c.method === "POST")
    assert.equal(posts.length, 1)
    const payload = JSON.parse(posts[0].body)
    assert.equal(Object.hasOwn(payload, "assignee_slot"), false)
    assert.equal(payload.operation, "create_document_draft")
    assert.equal(payload.include_source_text, true)
    assert.equal(Object.hasOwn(payload, "target_status"), false)
    assert.match(ui.container.textContent ?? "", /未処理/)
    assert.doesNotMatch(ui.container.textContent ?? "", /起動|再送する/)
    globalThis.__botHistoryPatch = { state: "completed", result_href: "/documents/99" }
    await ui.click("状態を再確認")
    assert.match(ui.container.textContent ?? "", /結果を保存しました/)
    assert.equal([...ui.container.querySelectorAll("a")].find(a => a.textContent === "結果を開く")?.getAttribute("href"), "/documents/99")
    assert.equal(ui.calls.some(c => c.path.endsWith("/wake")), false)
  } finally { await ui.close(); delete globalThis.__botHistoryPatch; delete globalThis.__botHistoryReady }
})

test("only draft-capable preview connections can be selected",async t=>{
 assigneeEntry(t);const ui=await mount(createElement(BotRequestPanel,{sourceKind:"task",sourceId:"1"}),{previewConnections:[{id:"22222222-2222-4222-8222-222222222222",client_name:"選べるBot",can_draft:true,can_status:false,can_wake:false},{id:"44444444-4444-4444-8444-444444444444",client_name:"読み取りだけ",can_draft:false,can_status:false,can_wake:false}]});
 try{await ui.click("Botに頼む");const options=[...ui.container.querySelector('select[aria-label="担当エージェント"]').options].filter(o=>o.value);assert.deepEqual(options.map(o=>o.textContent),["選べるBot"]);assert.doesNotMatch(ui.container.textContent,/読み取りだけ|Muse担当/)}finally{await ui.close()}
})

for(const {flag,assigneesAvailable} of [{flag:"false",assigneesAvailable:true},{flag:"true",assigneesAvailable:false}])test(`connection-scoped requests work without assignee routing (flag=${flag})`,async t=>{
 assigneeEntry(t);process.env.NEXT_PUBLIC_BOT_REQUEST_ASSIGNEES_ENABLED=flag;const ui=await mount(createElement(BotRequestPanel,{sourceKind:"document",sourceId:"1"}),{assigneesAvailable});
 try{await ui.click("Botに頼む");await enterInstruction(ui.container);await ui.click("この内容でBotに依頼する");const post=ui.calls.find(c=>c.path==="/api/v1/bot/requests"&&c.method==="POST");assert.ok(post);assert.equal(Object.hasOwn(JSON.parse(post.body),"assignee_slot"),false);assert.equal(ui.calls.some(c=>c.method==="PUT"),false)}finally{await ui.close()}
})

test("history refresh cannot strand a failed cancellation in its busy state", async () => {
  const ui = await mount(createElement(BotRequestPanel, { sourceKind: "task", sourceId: "1" }), { holdCancel: true })
  try {
    await ui.click("依頼の履歴")
    await ui.click("取り消す")
    assert.ok([...ui.container.querySelectorAll("button")].some(b => b.textContent === "取消中…"))
    const refresh = [...ui.container.querySelectorAll("button")].find(b => b.textContent === "状態を再確認")!
    assert.equal(refresh.disabled, true)
    const before = ui.calls.length
    await act(async () => refresh.click())
    assert.equal(ui.calls.length, before)
    await ui.releaseCancel()
    assert.match(ui.container.querySelector('[role="alert"]')?.textContent ?? "", /取消しを確認できませんでした/)
    assert.equal([...ui.container.querySelectorAll("button")].find(b => b.textContent === "取り消す")?.disabled, false)
    assert.equal(refresh.disabled, false)
    await ui.click("状態を再確認")
    assert.equal(ui.calls.filter(c => c.path.endsWith("/cancel")).length, 1)
  } finally { await ui.releaseCancel(); await ui.close() }
})

for (const change of ["owner", "source"]) test(`a late saved request cannot erase the new ${change}'s instruction`, async () => {
  const ui = await mount(createElement(BotRequestPanel, { sourceKind: "task", sourceId: "1" }), { holdSave: true })
  try {
    await ui.click("Botに頼む")
    await enterInstruction(ui.container, "前の対象への依頼")
    await ui.click("この内容でBotに依頼する")
    if (change === "owner") await ui.switchToB()
    else await ui.render(createElement(BotRequestPanel, { sourceKind: "document", sourceId: "9" }))
    assert.equal(ui.container.querySelector("textarea")?.value, "")
    await enterInstruction(ui.container, "新しい対象にだけ残す依頼")
    await ui.releaseSave()
    assert.equal(ui.container.querySelector("textarea")?.value, "新しい対象にだけ残す依頼")
    assert.doesNotMatch(ui.container.textContent ?? "", /依頼を保存しました/)
  } finally { await ui.releaseSave(); await ui.close() }
})

for (const change of ["owner", "source"]) test(`a former cancellation cannot block the new ${change}'s history`, async () => {
  const ui = await mount(createElement(BotRequestPanel, { sourceKind: "task", sourceId: "1" }), { holdCancel: true })
  try {
    await ui.click("依頼の履歴")
    await ui.click("取り消す")
    if (change === "owner") await ui.switchToB()
    else await ui.render(createElement(BotRequestPanel, { sourceKind: "task", sourceId: "2" }))
    await ui.click("依頼の履歴")
    const refresh = [...ui.container.querySelectorAll("button")].find(b => b.textContent === "状態を再確認")!
    assert.equal(refresh.disabled, false)
    await ui.releaseCancel()
    assert.equal(refresh.disabled, false)
    assert.equal(ui.container.querySelector('[role="alert"]'), null)
    await ui.click("状態を再確認")
  } finally { await ui.releaseCancel(); await ui.close() }
})

test("a late saved request cannot erase edits in a reopened form for the same item", async () => {
  const ui = await mount(createElement(BotRequestPanel, { sourceKind: "document", sourceId: "1" }), { holdSave: true })
  try {
    await ui.click("Botに頼む")
    await enterInstruction(ui.container, "保存待ちの古い依頼")
    await ui.click("この内容でBotに依頼する")
    await ui.click("閉じる")
    await ui.click("Botに頼む")
    await enterInstruction(ui.container, "再開して書いた依頼")
    await ui.releaseSave()
    assert.equal(ui.container.querySelector("textarea")?.value, "再開して書いた依頼")
    assert.doesNotMatch(ui.container.textContent ?? "", /依頼を保存しました/)
  } finally { await ui.releaseSave(); await ui.close() }
})


test("Task selects an available connection by name without exposing route binding", async t => {
  assigneeEntry(t)
  const ui = await mount(createElement(BotRequestPanel, { sourceKind: "task", sourceId: "1" }))
  try {
    assert.doesNotMatch(ui.container.textContent ?? "", /担当の接続を設定する/)
    await ui.click("Botに頼む")
    const select = ui.container.querySelector<HTMLSelectElement>('select[name="task_bot"]')
    assert.equal(select?.value, "22222222-2222-4222-8222-222222222222")
    assert.deepEqual([...select!.options].filter(o => o.value).map(o => o.value), ["22222222-2222-4222-8222-222222222222"])
    assert.equal(ui.container.querySelector('select[name="assignee_connection"]'), null)
    assert.equal(ui.container.querySelector('a[href="/settings/bots"]'), null)
    assert.equal(ui.calls.some(c => c.method === "PUT"), false)
  } finally { await ui.close() }
})

for (const stale of [false, true]) test(`Task can use an active connection when its old route is ${stale ? "stale" : "missing"}`, async t => {
 assigneeEntry(t,{connection_id:null,connection_stale:stale,can_draft:false});
 const ui=await mount(createElement(BotRequestPanel,{sourceKind:"task",sourceId:"1"}));
 try{await ui.click("Botに頼む");const select=ui.container.querySelector('select[aria-label="担当エージェント"]');assert.equal(select.disabled,false);assert.equal(select.value,"22222222-2222-4222-8222-222222222222");assert.equal(ui.container.querySelector('a[href="/settings/bots"]'),null);await enterInstruction(ui.container);await ui.click("この内容でBotに依頼する");assert.equal(ui.calls.filter(c=>c.method==="POST"&&c.path==="/api/v1/bot/requests").length,1)}finally{await ui.close()}
})

test("Settings discards a previous owner's late connection response",async t=>{
 globalThis.__botConnections=[connection({client_name:"前のアカウントの接続"})];t.after(()=>{delete globalThis.__botConnections});const ui=await mount(createElement(BotConnectionsPanel),{holdOwnerA:true});
 try{globalThis.__botConnections=[connection({client_name:"現在のアカウントの接続"})];await ui.switchToB();await ui.releaseA();assert.match(ui.container.textContent,/現在のアカウントの接続/);assert.doesNotMatch(ui.container.textContent,/前のアカウントの接続/);assert.equal(ui.calls.some(c=>c.method!=="GET"),false)}finally{await ui.close()}
})


test("a legacy Worker keeps the title-only Task disclosure and receives no new opt-in", async () => {
  const ui = await mount(createElement(BotRequestPanel, { sourceKind: "task", sourceId: "1", status: "pending" }), { taskBodySupported: false })
  try {
    await ui.click("Botに頼む")
    assert.match(ui.container.textContent ?? "", /タスクの説明文は含みません/)
    assert.doesNotMatch(ui.container.textContent ?? "", /保存済みの目的・判断・問題・成果・説明/)
    await enterInstruction(ui.container)
    await ui.click("この内容でBotに依頼する")
    const post = ui.calls.find(c => c.path === "/api/v1/bot/requests" && c.method === "POST")
    assert.ok(post)
    assert.equal(Object.hasOwn(JSON.parse(post.body), "include_task_body"), false)
  } finally { await ui.close() }
})

test("history distinguishes notification receipt from completion", async () => {
  const ui = await mount(createElement(BotRequestPendingGuide, { notificationAccepted: true }))
  try {
    assert.match(ui.container.textContent ?? "", /通知の受付記録があります。作業の完了ではありません/)
    assert.doesNotMatch(ui.container.textContent ?? "", /受付は確認できていません/)
  } finally { await ui.close() }
})

test("legacy history gives the next step only for an open request",async()=>{
 const ui=await mount(createElement(BotRequestPanel,{sourceKind:'task',sourceId:'1',status:'pending'}))
 try{assert.match(ui.container.textContent??"",/Botが取得し、結果をReNoteへ保存するまで未処理です/);assert.equal(ui.calls.some(c=>c.path.endsWith('/wake')),false)}finally{await ui.close()}
})
test("conversation history explains pending results without reopening wake retry UI",async()=>{
 const rows=[item('往復の依頼',{conversation_id:requestId,wake_state:null})]
 const ui=await mount(createElement(BotConversationHistory,{owner:'owner-a',rows,truncated:false,error:null,revision:0,onRefresh(){},renderReply(){return null}}))
 try{assert.match(ui.container.textContent??"",/Botが取得し、結果をReNoteへ保存するまで未処理です/);assert.doesNotMatch(ui.container.textContent??"",/起動を再送する/);assert.equal(ui.calls.some(c=>c.method!=='GET'),false)}finally{await ui.close()}
})

test("mixed pending receipts do not imply notification for every request in history", async () => {
  const rows = [item("受付あり", { wake_state: "accepted" }), item("受付不明", { id: crypto.randomUUID(), wake_state: null })]
  const ui = await mount(createElement(BotConversationHistory, { owner: "owner-a", rows, truncated: false, error: null, revision: 0, onRefresh() {}, renderReply() { return null } }))
  try {
    assert.match(ui.container.textContent ?? "", /自動通知の受付は確認できていません/)
    assert.doesNotMatch(ui.container.textContent ?? "", /通知の受付記録があります/)
  } finally { await ui.close() }
})

test("pending guide is informational only",async()=>{
 const ui=await mount(createElement(BotRequestPendingGuide))
 try{
  assert.match(ui.container.textContent??"",/依頼先のアプリ/)
  assert.equal(ui.container.querySelector("button, textarea, a"),null)
  assert.equal(ui.calls.some(c=>c.method!=="GET"),false)
 }finally{await ui.close()}
})
test("a completed legacy history omits pending instructions",async()=>{
 globalThis.__botHistoryPatch={state:'completed',result_href:'/documents/99'}
 const ui=await mount(createElement(BotRequestPanel,{sourceKind:'task',sourceId:'1',status:'pending'}))
 try{assert.equal(Boolean(ui.container.querySelector('[aria-label="未処理の依頼の進め方"]')),false)}finally{await ui.close();delete globalThis.__botHistoryPatch}
})

for (const conversation of [false, true]) test(`${conversation ? "conversation" : "legacy"} history shows one pending guide in the selected view with the form open`, async () => {

  if (conversation) globalThis.__botHistoryPatch = { conversation_id: requestId }
  const ui = await mount(createElement(BotRequestPanel, { sourceKind: "task", sourceId: "1", status: "pending" }))
  const guides = () => visibleNodes(ui.container, '[aria-label="未処理の依頼の進め方"]')
  try {
    assert.equal(guides().length, 0)
    await ui.click("履歴一覧")
    assert.equal(guides().length, 1)
    await ui.click("依頼する")
    await ui.click("Botに頼む")
    assert.equal(guides().length, 0)
    assert.doesNotMatch(visibleText(ui.container), /コピー|未処理の依頼を開く/)
    assert.equal(ui.container.querySelector('a[href="/tasks/1"]'), null)
    assert.doesNotMatch(visibleText(ui.container), /未処理を再確認/)
    await ui.click("履歴一覧")
    assert.equal(guides().length, 1)
    await ui.click("依頼する")
    await ui.click("閉じる")
    assert.equal(guides().length, 0)
    await ui.click("履歴一覧")
    assert.equal(guides().length, 1)
    assert.equal(ui.calls.some(c => c.method !== "GET"), false)
  } finally { await ui.close(); delete globalThis.__botHistoryPatch }
})

test("saving the request shows a single pending guide only in history", async () => {

  delete globalThis.__botHistoryReady
  const ui = await mount(createElement(BotRequestPanel, { sourceKind: "task", sourceId: "1", status: "pending" }), { revealHistoryOnSave: true })
  try {
    await ui.click("Botに頼む")
    assert.equal(ui.container.querySelectorAll('[aria-label="未処理の依頼の進め方"]').length, 0)
    await enterInstruction(ui.container)
    await ui.click("この内容でBotに依頼する")
    assert.match(ui.container.textContent ?? "", /依頼を保存しました/)
    assert.equal(ui.container.querySelector('[aria-label="未処理の依頼の確認"]'), null)
    await ui.click("履歴一覧")
    assert.equal(visibleNodes(ui.container, '[aria-label="未処理の依頼の進め方"]').length, 1)
    assert.equal(ui.calls.filter(c => c.method === "POST").length, 1)
    assert.equal(ui.calls.some(c => c.path.endsWith("/wake")), false)
  } finally { await ui.close(); delete globalThis.__botHistoryReady }
})

for (const [sourceKind, previewStatus, previewCode] of [
  ["document", 404, "not_found"], ["task", 404, "not_found"], ["document", 503, "bot_disabled"],
] as const) test(`${sourceKind}: unavailable Bot preview (${previewCode}) offers settings and retries only the preview`, async () => {
  const ui = await mount(createElement(BotRequestPanel, { sourceKind, sourceId: "1" }), { previewStatus, previewCode })
  try {
    await ui.click("Botに頼む")
    const link = ui.container.querySelector('a[href="/settings/bots"]')
    assert.ok(link)
    assert.equal(link.textContent, "Botの接続設定を開く")
    assert.equal(link.getAttribute("target"), sourceKind === "task" ? "_blank" : null)
    if (sourceKind === "task") assert.match(link.getAttribute("rel"), /noopener noreferrer/)
    assert.match(ui.container.textContent, /今はBotに依頼できません/)
    assert.doesNotMatch(ui.container.textContent, /HTTP|見つかりません|確認しています/)
    assert.equal(ui.container.querySelector('button[type="submit"]'), null)
    ui.setPreviewStatus(200)
    const before = ui.calls.length
    await ui.click("もう一度試す")
    assert.deepEqual(ui.calls.slice(before).map(c => [c.method, c.path]), [["GET", "/api/v1/bot/requests/preview"]])
    assert.match(ui.container.textContent, /Aの対象/)
    assert.equal(ui.container.querySelector('[role="alert"]'), null)
  } finally { await ui.close() }
})

test("a missing Bot request target keeps its own guidance without suggesting a connection change", async () => {
  const ui = await mount(createElement(BotRequestPanel, { sourceKind: "document", sourceId: "1" }), { previewStatus: 404, previewCode: "target_unavailable" })
  try {
    await ui.click("Botに頼む")
    assert.match(ui.container.textContent, /対象を確認できません/)
    assert.doesNotMatch(ui.container.textContent, /HTTP|確認しています/)
    assert.equal(ui.container.querySelector('a[href="/settings/bots"]'), null)
  } finally { await ui.close() }
})

test("unavailable Bot history offers settings and clears the notice after a successful retry", async () => {
  const ui = await mount(createElement(BotRequestPanel, { sourceKind: "document", sourceId: "1" }), { historyStatus: 404 })
  try {
    await ui.click("履歴一覧")
    assert.ok(ui.container.querySelector('a[href="/settings/bots"]'))
    assert.match(ui.container.querySelector('[role="status"]')?.textContent ?? "", /まだ表示できる履歴はありません/)
    assert.equal(ui.container.querySelector('[role="alert"]'), null)
    assert.doesNotMatch(ui.container.textContent, /HTTP|見つかりません/)
    ui.setHistoryStatus(200)
    await ui.click("履歴を更新")
    assert.match(ui.container.textContent, /この項目への依頼はまだありません/)
    assert.equal(ui.container.querySelector('a[href="/settings/bots"]'), null)
    assert.equal(ui.container.querySelector('[role="alert"]'), null)
    assert.ok(ui.calls.every(c => c.method === "GET"))
  } finally { await ui.close() }
})

test("a 404 while refreshing keeps the visible request history", async () => {
  const ui = await mount(createElement(BotRequestPanel, { sourceKind: "task", sourceId: "1" }))
  try {
    await ui.click("履歴一覧")
    await ui.click("依頼の履歴")
    assert.match(visibleText(ui.container), /Aの依頼文/)
    ui.setHistoryStatus(404)
    await ui.click("状態を再確認")
    assert.match(visibleText(ui.container), /Aの依頼文/)
    assert.match(ui.container.querySelector('[role="alert"]')?.textContent ?? "", /履歴を更新できませんでした/)
    assert.doesNotMatch(visibleText(ui.container), /履歴はありません|HTTP 404|見つかりません/)
  } finally { await ui.close() }
})

test("after a failed submission, opening settings from history preserves the draft without resending", async t => {
  const open = t.mock.method(win, "open", () => null)
  const ui = await mount(createElement(BotRequestPanel, { sourceKind: "document", sourceId: "1" }), {
    historyStatus: 404,
    saveError: { status: 404, code: "not_found", message: "見つかりません。" },
  })
  try {
    await ui.click("Botに頼む")
    await enterInstruction(ui.container, "編集中の依頼文")
    await ui.click("この内容でBotに依頼する")
    assert.doesNotMatch(ui.container.textContent, /HTTP|見つかりません/)
    assert.equal(visibleNodes(ui.container, 'a[href="/settings/bots"]')[0]?.getAttribute("target"), "_blank")
    assert.equal(ui.container.querySelector("textarea")?.value, "編集中の依頼文")
    await ui.click("履歴一覧")
    const [settings] = visibleNodes(ui.container, 'a[href="/settings/bots"]')
    assert.ok(settings instanceof HTMLElement)
    await act(async () => settings.click())
    assert.deepEqual(open.mock.calls.map(call => call.arguments.slice(0, 2)), [[win.location.origin + "/settings/bots", "_blank"]])
    assert.match(settings.getAttribute("rel") ?? "", /noopener noreferrer/)
    await ui.click("依頼する")
    assert.equal(ui.container.querySelector("textarea")?.value, "編集中の依頼文")
    assert.equal(ui.calls.filter(c => c.method === "POST").length, 1)
  } finally { await ui.close() }
})

test("an unconfigured Document with no connections shows a settings link beside the explanation", async t => {
  assigneeEntry(t, { connection_id: null, client_name: null, can_draft: false })
  const ui = await mount(createElement(BotRequestPanel, { sourceKind: "document", sourceId: "1" }), { previewConnections: [] })
  try {
    await ui.click("Botに頼む")
    const link = [...ui.container.querySelectorAll("a")].find(node => node.textContent === "接続設定")
    assert.ok(link)
    assert.equal(link.getAttribute("href"), "/settings/bots")
    assert.match(link.parentElement?.textContent ?? "", /担当エージェント未設定/)
    assert.equal(ui.container.querySelector('select[aria-label="担当エージェント"]'), null)
    assert.doesNotMatch(ui.container.textContent ?? "", /使える接続|有効な接続/)
    assert.equal(ui.container.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled, true)
    assert.equal(ui.calls.some(call => call.method !== "GET"), false)
  } finally { await ui.close() }
})


test("sheet requests block unsaved data, keep the instruction and refresh the saved version before sending", async t => {
  assigneeEntry(t)
  const ui = await mount(createElement(SourceReadyPanel, { documentId: "1", revision: 0, blockedReason: "未保存の変更があります" }))
  try {
    assert.equal([...ui.container.querySelectorAll("button")].find(b => b.textContent === "Botに頼む")?.disabled, true)
    await ui.render(createElement(SourceReadyPanel, { documentId: "1", revision: 0, blockedReason: null }))
    await ui.click("Botに頼む")
    const area=ui.container.querySelector("textarea")!
    await act(async()=>{Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype,"value")?.set?.call(area,"シート全体を要約して下書きに保存");area.dispatchEvent(new win.Event("input",{bubbles:true}))})
    await ui.render(createElement(SourceReadyPanel, { documentId: "1", revision: 0, blockedReason: "保存が完了していません" }))
    await act(async()=>ui.container.querySelector("form")!.requestSubmit())
    assert.equal(ui.calls.some(c=>c.method === "POST"), false)
    const reads=ui.calls.filter(c=>c.path.endsWith("/preview")).length
    globalThis.__sheetPreviewVersion="2:2026-11-30T01:00:00.123456Z"
    await ui.render(createElement(SourceReadyPanel, { documentId: "1", revision: 1, blockedReason: null }))
    assert.ok(ui.calls.filter(c=>c.path.endsWith("/preview")).length > reads)
    assert.equal(ui.container.querySelector("textarea")?.value,"シート全体を要約して下書きに保存")
    await ui.click("この内容でBotに依頼する")
    const post=ui.calls.find(c=>c.method === "POST" && c.path === "/api/v1/bot/requests")
    assert.ok(post)
    const body=JSON.parse(post.body)
    assert.equal(body.source_kind,"document");assert.equal(body.source_id,"1");assert.equal(body.include_source_text,true)
    assert.equal(body.expected_source_version,globalThis.__sheetPreviewVersion);assert.equal(body.operation,"create_document_draft")
    assert.ok(ui.calls.some(c=>c.path === "/api/v1/bot/requests" && new URLSearchParams(c.search).get("source_id") === "1"))
  } finally {await ui.close();delete globalThis.__sheetPreviewVersion}
})
test("sheet Bot requests respect the existing feature flag",async()=>{
 const previous=process.env.NEXT_PUBLIC_BOT_REQUESTS_UI_ENABLED;process.env.NEXT_PUBLIC_BOT_REQUESTS_UI_ENABLED="false"
 const ui=await mount(createElement(SourceReadyPanel,{documentId:"1",revision:0,blockedReason:null}))
 try {assert.equal(ui.container.textContent,"");assert.equal(ui.calls.length,0)}finally{await ui.close();process.env.NEXT_PUBLIC_BOT_REQUESTS_UI_ENABLED=previous}
})


for (const sourceKind of ["task", "document"]) test(`${sourceKind}: stale route still permits choosing an active connection`, async t => {
  assigneeEntry(t, { connection_id: null, connection_stale: true, can_draft: false })
  const ui = await mount(createElement(BotRequestPanel, { sourceKind, sourceId: "1" }))
  try {
    await ui.click("Botに頼む")
    const select = ui.container.querySelector('select[aria-label="担当エージェント"]')!
    assert.ok(select)
    assert.equal(select.disabled, false)
    assert.equal(select.value, "22222222-2222-4222-8222-222222222222")
    assert.ok([...select.options].some(o => o.textContent === "QA"))
    assert.equal(ui.container.querySelector('a[href="/settings/bots"]'), null)
    await enterInstruction(ui.container)
    await ui.click("この内容でBotに依頼する")
    const post = ui.calls.find(c => c.path === "/api/v1/bot/requests" && c.method === "POST")
    assert.ok(post)
    assert.equal(JSON.parse(post.body).connection_id, select.value)
    assert.equal(Object.hasOwn(JSON.parse(post.body), "assignee_slot"), false)
  } finally { await ui.close() }
})

test("Bot settings contains no assignee route controls or route fetch", async () => {
  const ui = await mount(createElement(BotConnectionsPanel))
  try {
    assert.doesNotMatch(ui.container.textContent ?? "", /担当の接続|担当に固定/)
    assert.equal(ui.calls.some(c => c.path.endsWith("/assignees")), false)
    assert.equal(ui.calls.some(c => c.path.startsWith("/api/v1/bot/requests")), false)
  } finally { await ui.close() }
})

for (const code of ["assignee_pending", "assignee_conflict", "assignee_unconfigured"]) test(`a known route ${code} still saves directly to the chosen connection`,async t=>{
 assigneeEntry(t,{connection_id:null,connection_stale:true});const ui=await mount(createElement(BotRequestPanel,{sourceKind:"task",sourceId:"1"}),{bindingError:{status:409,code}});
 try{await ui.click("Botに頼む");await enterInstruction(ui.container);await ui.click("この内容でBotに依頼する");const posts=ui.calls.filter(c=>c.method==="POST"&&c.path==="/api/v1/bot/requests");assert.equal(posts.length,1);assert.equal(Object.hasOwn(JSON.parse(posts[0].body),"assignee_slot"),false);assert.equal(ui.calls.filter(c=>c.method==="PUT").length,1)}finally{await ui.close()}
})
test("an ambiguous binding failure never proceeds to a request write",async t=>{
 assigneeEntry(t,{connection_id:null});const ui=await mount(createElement(BotRequestPanel,{sourceKind:"task",sourceId:"1"}),{bindingError:{status:503,code:"temporarily_unavailable"}});
 try{await ui.click("Botに頼む");await enterInstruction(ui.container);await ui.click("この内容でBotに依頼する");assert.equal(ui.calls.some(c=>c.method==="POST"),false);assert.match(ui.container.querySelector('[role="alert"]')?.textContent??"",/固定を変更できません/)}finally{await ui.close()}
})
test("a late route binding cannot save a request under a different owner",async t=>{
 assigneeEntry(t,{connection_id:null});const ui=await mount(createElement(BotRequestPanel,{sourceKind:"task",sourceId:"1"}),{holdBinding:true});
 try{await ui.click("Botに頼む");await enterInstruction(ui.container,"Aの依頼");await ui.click("この内容でBotに依頼する");assert.equal(ui.calls.filter(c=>c.method==="PUT").length,1);await ui.switchToB();await ui.releaseA();assert.equal(ui.calls.some(c=>c.method==="POST"),false);assert.doesNotMatch(ui.container.textContent,/Aの依頼|依頼を保存しました/)}finally{await ui.releaseA();await ui.close()}
})
test("a previous chosen connection is preferred on reopening and is not visible as a raw ID",async t=>{
 assigneeEntry(t);const id="44444444-4444-4444-8444-444444444444";const ui=await mount(createElement(BotRequestPanel,{sourceKind:"task",sourceId:"1"}),{previewConnections:[{id:"22222222-2222-4222-8222-222222222222",client_name:"最初のBot",can_draft:true,can_wake:false},{id,client_name:null,can_draft:true,can_wake:false}]});
 try{await ui.click("Botに頼む");const select=ui.container.querySelector('select[aria-label="担当エージェント"]');await act(async()=>{select.value=id;select.dispatchEvent(new win.Event("change",{bubbles:true}))});await ui.click("閉じる");await ui.click("Botに頼む");assert.equal(ui.container.querySelector('select[aria-label="担当エージェント"]').value,id);assert.match(ui.container.textContent,/名称未設定/);assert.doesNotMatch(ui.container.textContent,/44444444|22222222/);assert.equal(ui.calls.some(c=>c.method!=="GET"),false)}finally{await ui.close()}
})

test("duplicate connection names and unnamed connections are distinguishable without raw IDs", async t => {
  assigneeEntry(t)
  const candidates = ["同名のBot", "同名のBot", null, null, "固有名のBot"].map((client_name, i) => ({
    id: `${i + 2}${"0".repeat(7)}-2222-4222-8222-222222222222`, client_name, can_draft: true, can_wake: false,
  }))
  const ui = await mount(createElement(BotRequestPanel, { sourceKind: "task", sourceId: "1" }), { previewConnections: candidates })
  try {
    await ui.click("Botに頼む")
    const labels = [...ui.container.querySelector('select[aria-label="担当エージェント"]').options].filter(o => o.value).map(o => o.textContent)
    assert.equal(new Set(labels).size, candidates.length)
    assert.ok(labels.slice(0, 4).every(label => /照合コード/.test(label)))
    assert.equal(labels[4], "固有名のBot")
    const select = ui.container.querySelector('select[aria-label="担当エージェント"]')
    // Mobile selects can clip their chosen option. Keep the selected code on its own wrapping line.
    assert.match(select.closest("label").parentElement.querySelector("p").textContent, /照合コード 2000-0000/)
    for (const candidate of candidates) assert.equal(ui.container.textContent.includes(candidate.id), false)
  } finally { await ui.close() }
})

for (const outsideCandidates of [false, true]) for (const errorCode of [null, "pending_request_exists", "snapshot_too_large"]) test(`an active MCP route is not changed by a per-request choice (outside candidates=${outsideCandidates}, save=${errorCode ?? "ok"})`, async t => {
  const first = "22222222-2222-4222-8222-222222222222", chosen = "44444444-4444-4444-8444-444444444444"
  const routed = outsideCandidates ? "66666666-6666-4666-8666-666666666666" : first
  assigneeEntry(t, { connection_id: routed, connection_stale: false })
  const ui = await mount(createElement(BotRequestPanel, { sourceKind: "task", sourceId: "1" }), {
    previewConnections: [{ id: first, client_name: "Bot A", can_draft: true }, { id: chosen, client_name: "Bot B", can_draft: true }],
    ...(errorCode ? { saveError: { status: 409, code: errorCode, message: "保存できません" } } : {}),
  })
  try {
    await ui.click("Botに頼む")
    const select = ui.container.querySelector('select[aria-label="担当エージェント"]')
    // Also exercise the first suggested choice when an active route is outside LIMIT 20.
    if (!outsideCandidates) await act(async () => { select.value = chosen; select.dispatchEvent(new win.Event("change", { bubbles: true })) })
    await enterInstruction(ui.container)
    await ui.click("この内容でBotに依頼する")
    assert.equal(ui.calls.filter(c => c.method === "PUT").length, 0)
    const posts = ui.calls.filter(c => c.method === "POST" && c.path === "/api/v1/bot/requests")
    assert.equal(posts.length, 1)
    assert.equal(JSON.parse(posts[0].body).connection_id, outsideCandidates ? first : chosen)
    assert.equal(Object.hasOwn(JSON.parse(posts[0].body), "assignee_slot"), false)
    assert.equal(globalThis.__botAssignees[0].connection_id, routed)
  } finally { await ui.close() }
})

for (const failure of ["403", "network"]) test(`route repair ${failure} failure never proceeds to POST`, async t => {
  assigneeEntry(t, { connection_id: null, connection_stale: true })
  const ui = await mount(createElement(BotRequestPanel, { sourceKind: "task", sourceId: "1" }), failure === "403"
    ? { bindingError: { status: 403, code: "forbidden" } }
    : { bindingNetworkError: true })
  try {
    await ui.click("Botに頼む")
    await enterInstruction(ui.container)
    await ui.click("この内容でBotに依頼する")
    assert.equal(ui.calls.filter(c => c.method === "PUT").length, 1)
    assert.equal(ui.calls.some(c => c.method === "POST"), false)
    assert.ok(ui.container.querySelector('[role="alert"]'))
    assert.equal(globalThis.__botAssignees[0].connection_id, null)
  } finally { await ui.close() }
})

test("a previous owner's late preview cannot add its Bot names to the next owner's options", async t => {
  assigneeEntry(t)
  const ui = await mount(createElement(BotRequestPanel, { sourceKind: "task", sourceId: "1" }), {
    holdOwnerA: true,
    previewConnectionsByOwner: {
      a: [{ id: "22222222-2222-4222-8222-222222222222", client_name: "AだけのBot", can_draft: true }],
      b: [{ id: "44444444-4444-4444-8444-444444444444", client_name: "BだけのBot", can_draft: true }],
    },
  })
  try {
    await ui.click("Botに頼む")
    await ui.switchToB()
    await ui.releaseA()
    const select = ui.container.querySelector('select[aria-label="担当エージェント"]')
    assert.match(select.textContent, /BだけのBot/)
    assert.doesNotMatch(select.textContent, /AだけのBot/)
    assert.equal(select.value, "44444444-4444-4444-8444-444444444444")
    assert.equal(ui.calls.some(c => c.method !== "GET"), false)
  } finally { await ui.releaseA(); await ui.close() }
})

for (const sourceKind of ["task", "document"]) test(`${sourceKind}: connection settings preserve an open Task or a draft`, async t => {
  assigneeEntry(t, { connection_id: null })
  const ui = await mount(createElement(BotRequestPanel, { sourceKind, sourceId: "1" }), { previewConnections: [] })
  try {
    await ui.click("Botに頼む")
    const link = ui.container.querySelector('a[href="/settings/bots"]')
    assert.ok(link)
    assert.equal(link.getAttribute("target"), sourceKind === "task" ? "_blank" : null)
    if (sourceKind === "task") assert.match(link.getAttribute("rel"), /noopener/)
    await enterInstruction(ui.container)
    assert.equal(link.getAttribute("target"), "_blank")
    assert.match(link.getAttribute("rel"), /noopener noreferrer/)
  } finally { await ui.close() }
})

test("unnamed connections use the same Japanese label in settings", async () => {
  globalThis.__botConnections = [connection({ client_name: null })]
  const ui = await mount(createElement(BotConnectionsPanel))
  try {
    assert.match(ui.container.textContent, /名称未設定/)
    assert.doesNotMatch(ui.container.textContent, /名前なし/)
  } finally { await ui.close(); delete globalThis.__botConnections }
})

test("reconsent's new route supersedes the last saved predecessor even when both are still active", async t => {
  assigneeEntry(t)
  const oldId = "22222222-2222-4222-8222-222222222222", newId = "44444444-4444-4444-8444-444444444444"
  const ui = await mount(createElement(BotRequestPanel, { sourceKind: "task", sourceId: "1" }), {
    previewConnections: [oldId, newId].map(id => ({ id, client_name: "同じBot", can_draft: true })),
  })
  try {
    await ui.click("Botに頼む")
    await enterInstruction(ui.container)
    await ui.click("この内容でBotに依頼する")
    assert.equal(ui.calls.filter(c => c.method === "PUT").length, 0)
    await ui.click("閉じる")
    globalThis.__botAssignees = globalThis.__botAssignees.map(route => ({ ...route, connection_id: newId }))
    await ui.click("Botに頼む")
    const select = ui.container.querySelector('select[aria-label="担当エージェント"]')
    assert.equal(select.value, newId)
    await enterInstruction(ui.container)
    await ui.click("この内容でBotに依頼する")
    const posts = ui.calls.filter(c => c.method === "POST" && c.path === "/api/v1/bot/requests")
    assert.equal(JSON.parse(posts.at(-1).body).connection_id, newId)
    assert.equal(ui.calls.filter(c => c.method === "PUT").length, 0)
  } finally { await ui.close() }
})

for (const stale of [false, true]) for (const code of ["snapshot_too_large", "pending_request_exists"]) test(`route repair is disclosed and remains after POST fails (stale=${stale}, error=${code})`, async t => {
  assigneeEntry(t, { connection_id: stale ? "66666666-6666-4666-8666-666666666666" : null, connection_stale: stale })
  const ui = await mount(createElement(BotRequestPanel, { sourceKind: "task", sourceId: "1" }), {
    saveError: { status: 409, code, message: "依頼を保存できませんでした" },
  })
  try {
    await ui.click("Botに頼む")
    assert.match(ui.container.textContent, /Botから届く依頼の受け取り先も、この接続に設定します/)
    assert.match(ui.container.textContent, /依頼を保存できなくても、受け取り先の設定は残ります/)
    await enterInstruction(ui.container, "残す依頼文")
    await ui.click("この内容でBotに依頼する")
    const writes = ui.calls.filter(c => c.method === "PUT" || c.method === "POST")
    assert.deepEqual(writes.map(c => c.method), ["PUT", "POST"])
    assert.equal(globalThis.__botAssignees[0].connection_id, JSON.parse(writes[1].body).connection_id)
    assert.ok(ui.container.querySelector('[role="alert"]'))
    assert.equal(ui.container.querySelector("textarea").value, "残す依頼文")
    assert.doesNotMatch(ui.container.textContent, /依頼を保存しました/)
  } finally { await ui.close() }
})

for (const sourceKind of ["task", "document"]) for (const threaded of [false, true]) {
  test(`${sourceKind} disconnected history requires an explicit fresh destination (threaded=${threaded})`, async t => {
    assigneeEntry(t, { connection_id: null, connection_stale: true })
    globalThis.__botHistoryReady = true
    const restricted = "Aの依頼文\n参考資料：[前稿]のみ参照可。他の資料は使わない"
    const patch = { instruction: restricted + "\n参考資料：[旧資料](/documents/42) ", created_by_bot: threaded, connection_disconnected: true, source_kind: sourceKind, source_id: "1", ...(threaded ? { conversation_id: requestId } : {}) }
    globalThis.__botHistoryPatch = patch

    const chosen = crypto.randomUUID()
    const ui = await mount(createElement(BotRequestPanel, { sourceKind, sourceId: "1" }), {
      revealHistoryOnSave: true,
      previewConnections: [{ id: crypto.randomUUID(), client_name: "候補1", can_draft: true }, { id: chosen, client_name: "候補2", can_draft: true }],
    })
    try {
      await ui.click("履歴一覧")
      assert.match(visibleText(ui.container), /接続切れ/)
      if (threaded) await act(async () => ui.container.querySelector("li button").click())
      else await ui.click("依頼の履歴")
      assert.match(visibleText(ui.container), /新しい接続へ出し直してください/)
      assert.doesNotMatch(visibleText(ui.container), /通知を再送する|返信を待っています|自動通知の受付/)
      assert.equal(ui.container.querySelector('dialog,[role="dialog"]'), null)
      await ui.click("出し直す")
      assert.match(visibleText(ui.container), /今回の依頼先/)
      assert.match(visibleText(ui.container), /固定の担当は変わりません/)
      assert.match(visibleText(ui.container), /資料を選び直して/)
      assert.equal(ui.container.querySelector("textarea")!.value, restricted)
      assert.equal(ui.container.querySelectorAll('[aria-label^="資料「"]').length, 0)
      const select = ui.container.querySelector('select[name="task_bot"]')
      assert.equal(select.value, "")
      assert.equal(ui.container.querySelector('button[type="submit"]').disabled, true)
      await act(async () => { select.value = chosen; select.dispatchEvent(new win.Event("change", { bubbles: true })) })
      assert.equal(ui.calls.some(c => c.method !== "GET"), false)
      await ui.click("この内容でBotに依頼する")
      const writes = ui.calls.filter(c => c.method !== "GET")
      assert.deepEqual(writes.map(c => [c.method,c.path]), [["POST","/api/v1/bot/requests"]])
      const saved = JSON.parse(writes[0].body)
      assert.equal(saved.connection_id, chosen)
      assert.equal(saved.source_kind, sourceKind)
      assert.equal(saved.instruction, restricted)
      assert.equal(saved.reference_document_ids, undefined)
      assert.ok(saved.client_operation_id && saved.client_operation_id !== requestId)
      assert.equal(saved.reply_to_request_id, undefined)
      assert.equal(saved.assignee_slot, undefined)
      assert.match(visibleText(ui.container), /新しい依頼を保存しました。固定の担当は変わりません/)
    } finally {
      await ui.close()
      delete globalThis.__botHistoryReady
      delete globalThis.__botHistoryPatch
    }
  })
}

for (const canStatus of [false, true]) test(`status reissue requires a capable destination (available=${canStatus})`, async t => {
  globalThis.__botHistoryPatch = { connection_disconnected: true, operation: "set_task_status", target_status: "in_progress" }
  t.after(() => { delete globalThis.__botHistoryPatch; delete globalThis.__botHistoryReady })
  const id = crypto.randomUUID()
  const ui = await mount(createElement(BotRequestPanel, { sourceKind: "task", sourceId: "1" }), {
    previewConnections: [{ id, client_name: "候補", can_draft: true, can_status: canStatus }],
  })
  try {
    await ui.click("履歴一覧")
    await ui.click("依頼の履歴")
    await ui.click("出し直す")
    if (!canStatus) {
      assert.ok(ui.container.querySelector('a[href="/settings/bots"]'))
      assert.equal(ui.container.querySelector('button[type="submit"]').disabled, true)
      assert.equal(ui.calls.some(c => c.method !== "GET"), false)
      return
    }
    const select = ui.container.querySelector('select[name="task_bot"]')
    await act(async () => { select.value = id; select.dispatchEvent(new win.Event("change", { bubbles: true })) })
    await ui.click("この内容でBotに依頼する")
    const body = JSON.parse(ui.calls.find(c => c.method === "POST").body)
    assert.equal(body.operation, "set_task_status")
    assert.equal(body.target_status, "in_progress")
  } finally { await ui.close() }
})

test("タスクの最新稿は依頼順と完了順が逆でも先頭50件から外れても履歴APIのリンクを使う", async () => {
  const first = item("後から依頼し先に完了", { state: "completed", source_id: "1", result_href: "/documents/50" })
  const last = item("先に依頼し最後に完了", { id: crypto.randomUUID(), state: "completed", source_id: "1", result_href: "/documents/99" })
  for (const truncated of [false, true]) {
    const requests = truncated
      ? [first, ...Array.from({ length: 49 }, () => item("別の依頼", { id: crypto.randomUUID(), state: "cancelled" }))]
      : [first, last]
    globalThis.__botTaskHistoryPage = { requests, truncated, latest_draft_href: "/documents/99" }
    const ui = await mount(createElement(BotRequestPanel, { sourceKind: "task", sourceId: "1" }))
    try {
      await ui.click("履歴一覧")
      const link = [...ui.container.querySelectorAll("a")].find(a => a.textContent === "最新の下書きを開く")
      assert.equal(link?.getAttribute("href"), "/documents/99")
    } finally { await ui.close(); delete globalThis.__botTaskHistoryPage }
  }
})

test("履歴の表示時は非表示中の最新稿を信用せず、再取得に失敗したら再試行できる", async () => {
  const panel = (section: "request" | "history") => createElement(BotRequestPanel, { sourceKind: "task", sourceId: "1", section })
  globalThis.__botTaskHistoryPage = { requests: [item("依頼")], truncated: false, latest_draft_href: "/documents/99" }
  const ui = await mount(panel("request"))
  try {
    ui.setHistoryStatus(404)
    await ui.render(panel("history"))
    assert.equal(ui.container.querySelectorAll('a[href^="/documents/"]').length, 0)
    assert.match(visibleText(ui.container), /履歴を更新できませんでした/)
    ui.setHistoryStatus(200)
    globalThis.__botTaskHistoryPage.latest_draft_href = "/documents/50"
    await ui.click("もう一度試す")
    assert.equal(ui.container.querySelector('a[href^="/documents/"]')?.getAttribute("href"), "/documents/50")
  } finally { await ui.close(); delete globalThis.__botTaskHistoryPage }
})

test("最新稿の移動後は同じプロジェクトの旧稿を開き、タスクの移動後に候補がなければリンクを隠す", async () => {
  const requests = [
    item("最新稿", { state: "completed", source_id: "1", result_href: "/documents/99" }),
    item("旧稿", { id: crypto.randomUUID(), state: "completed", source_id: "1", result_href: "/documents/50" }),
  ]
  globalThis.__botTaskHistoryPage = { requests, truncated: false, latest_draft_href: "/documents/99" }
  const ui = await mount(createElement(BotRequestPanel, { sourceKind: "task", sourceId: "1" }))
  const link = () => [...ui.container.querySelectorAll("a")].find(a => a.textContent === "最新の下書きを開く")
  try {
    await ui.click("履歴一覧")
    assert.equal(link()?.getAttribute("href"), "/documents/99")
    await ui.click("依頼の履歴")
    await ui.click("依頼する")
    requests[0] = item("最新稿", { state: "completed", result_available: false })
    globalThis.__botTaskHistoryPage = { requests, truncated: false, latest_draft_href: "/documents/50" }
    ui.holdA(true)
    await ui.click("履歴一覧")
    assert.equal(ui.container.querySelectorAll('a[href^="/documents/"]').length, 0)
    ui.holdA(false)
    await ui.releaseA()
    assert.equal(link()?.getAttribute("href"), "/documents/50")
    assert.equal(ui.container.querySelectorAll('a[href="/documents/99"]').length, 0)
    assert.match(visibleText(ui.container), /表示できません/)
    await ui.click("依頼する")
    requests[1] = item("旧稿", { id: requests[1].id, state: "completed", result_available: false })
    globalThis.__botTaskHistoryPage = { requests, truncated: false, latest_draft_href: null }
    await ui.click("履歴一覧")
    assert.equal(ui.container.querySelectorAll('a[href^="/documents/"]').length, 0)
  } finally { await ui.releaseA(); await ui.close(); delete globalThis.__botTaskHistoryPage }
})

for (const threaded of [false, true]) test(`履歴の再確認中と失敗後は古い結果を開けず、再試行できる (threaded=${threaded})`, async () => {
  const result = item("依頼文", { state: "completed", result_href: "/documents/99", result_text: "移動前の本文",
    ...(threaded ? { conversation_id: requestId } : {}) })
  globalThis.__botTaskHistoryPage = { requests: [result], truncated: false, latest_draft_href: "/documents/99" }
  globalThis.__botHistoryPatch = result
  const ui = await mount(createElement(BotRequestPanel, { sourceKind: "task", sourceId: "1" }))
  const refresh = threaded ? "履歴を再取得" : "状態を再確認"
  const noResult = () => {
    assert.equal(ui.container.querySelectorAll('a[href^="/documents/"]').length, 0)
    assert.doesNotMatch(visibleText(ui.container), /移動前の本文/)
  }
  try {
    await ui.click("履歴一覧")
    if (threaded) await act(async () => ui.container.querySelector("li button").click())
    else await ui.click("依頼の履歴")
    assert.equal(ui.container.querySelectorAll('a[href="/documents/99"]').length, 2)
    ui.holdA(true)
    await ui.click(refresh)
    noResult()
    ui.setHistoryStatus(404)
    await ui.click("依頼する")
    await ui.click("履歴一覧")
    await ui.releaseA()
    noResult()
    assert.match(visibleText(ui.container), /履歴を更新できませんでした/)
    ui.holdA(false)
    ui.setHistoryStatus(200)
    await ui.click(threaded ? "もう一度試す" : refresh)
    assert.equal(ui.container.querySelectorAll('a[href="/documents/99"]').length, 2)
    ui.setHistoryStatus(404)
    await ui.click(refresh)
    noResult()
    assert.match(visibleText(ui.container), /履歴を更新できませんでした/)
  } finally {
    await ui.releaseA()
    await ui.close()
    delete globalThis.__botTaskHistoryPage
    delete globalThis.__botHistoryPatch
  }
})

test("タスクの依頼欄で履歴を展開せず完了した下書きだけを開ける", async () => {
  for (const [state, operation, result_href, expected, latest = result_href] of [
    ["completed", "create_document_draft", "/documents/99", "/documents/99"],
    ["completed", "create_document_draft", "/documents/50", undefined, null],
    ["completed", "set_task_status", "/tasks/1", undefined],
    ["pending", "create_document_draft", "/documents/99", undefined],
    ["completed", "create_document_draft", null, undefined],
    ["completed", "create_document_draft", "https://example.com", undefined],
  ]) {
    globalThis.__botTaskHistoryPage = { requests: [item("依頼", { state, operation, result_href, source_id: "1" })], truncated: false,
      latest_draft_href: state === "completed" && operation === "create_document_draft" ? latest : null }
    const ui = await mount(createElement(BotRequestPanel, { sourceKind: "task", sourceId: "1", status: "pending" }))
    try {
      await ui.click("履歴一覧")
      const link = [...ui.container.querySelectorAll("a")].find(a => a.textContent === "最新の下書きを開く")
      assert.equal(link?.getAttribute("href"), expected)
    } finally { await ui.close(); delete globalThis.__botTaskHistoryPage }
  }
})

test("a reissue with an incomplete legacy attachment requires the owner to revise the prompt", async t => {
  assigneeEntry(t, { connection_id: null, connection_stale: true })
  globalThis.__botHistoryReady = true
  globalThis.__botHistoryPatch = { instruction: "要約して", reference_needs_edit: true, connection_disconnected: true, source_kind: "task", source_id: "1" }
  t.after(() => { delete globalThis.__botHistoryReady; delete globalThis.__botHistoryPatch })
  const chosen = crypto.randomUUID()
  const ui = await mount(createElement(BotRequestPanel, { sourceKind: "task", sourceId: "1" }), {
    previewConnections: [{ id: chosen, client_name: "候補", can_draft: true }],
  })
  try {
    await ui.click("履歴一覧")
    await ui.click("依頼の履歴")
    await ui.click("出し直す")
    const select = ui.container.querySelector('select[name="task_bot"]')
    await act(async () => { select.value = chosen; select.dispatchEvent(new win.Event("change", { bubbles: true })) })
    const submit = ui.container.querySelector('button[type="submit"]')
    assert.equal(submit.disabled, true)
    assert.match(visibleText(ui.container), /参照条件を文章で/)
    const area = ui.container.querySelector("textarea")!
    const prompt = "要約して\n参考資料：[前稿]のみ参照可。"
    await act(async () => {
      Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value")!.set!.call(area, prompt)
      area.dispatchEvent(new win.Event("input", { bubbles: true }))
    })
    assert.equal(submit.disabled, false)
    await ui.click("この内容でBotに依頼する")
    assert.equal(JSON.parse(ui.calls.find(c => c.method === "POST")!.body).instruction, prompt)
  } finally { await ui.close() }
})

for (const threaded of [false,true]) test(`ambiguous stored requests explain how to correct them without a wake retry (threaded=${threaded})`, async () => {
  const result = item("要約して", { state: "pending", request_mode: "immediate", reference_needs_edit: true, wake_state: "rejected",
    ...(threaded ? { conversation_id: requestId } : {}) })
  globalThis.__botTaskHistoryPage = { requests: [result], truncated: false }
  globalThis.__botHistoryPatch = result
  const ui = await mount(createElement(BotRequestPanel, { sourceKind: "task", sourceId: "1" }))
  try {
    await ui.click("履歴一覧")
    if (threaded) await act(async () => ui.container.querySelector("li button").click())
    else await ui.click("依頼の履歴")
    assert.match(visibleText(ui.container), /参照条件を確認できないため、依頼を保留/)
    assert.match(visibleText(ui.container), /取り消す/)
    assert.doesNotMatch(visibleText(ui.container), /返信を待って|通知を再送する|起動を再送する/)
  } finally {
    await ui.close()
    delete globalThis.__botTaskHistoryPage
    delete globalThis.__botHistoryPatch
  }
})

for (const mode of ["none","title","body","unknown","expand","normal","refresh","revision","offline"]) test(`点検からの再依頼と通常返信で担当・送信内容・添付範囲を守る ${mode}`, async () => {
  const connectionId = "22222222-2222-4222-8222-222222222222"
  const row = item("前稿だけ参照する", {state:"completed", result_href:"/documents/99",result_available:true,result_title:"旧稿",
    conversation_id:requestId,connection_id:connectionId,source_attachment:mode==="unknown"?undefined:["expand","normal","refresh","revision","offline"].includes(mode)?"title":mode,
    draft_check:{state:"done",items:{heading:"attention",style:"unchecked"}}})
  globalThis.__botTaskHistoryPage = {requests:[row],truncated:false}
  globalThis.__botHistoryPatch = row
  const ui=await mount(createElement(BotRequestPanel,{sourceKind:"task",sourceId:"1"}),{checkReply:true})
  const clickInside = async (part:string) => {
    const button=[...ui.container.querySelectorAll("li button")].find(b=>b.textContent?.includes(part))
    assert.ok(button,part)
    await act(async()=>button.click())
  }
  try {
    await ui.click("履歴一覧")
    await act(async()=>ui.container.querySelector("li button").click())
    await clickInside("注意あり")
    assert.match(visibleText(ui.container),/見出しの指定を確認/)
    await clickInside("注意あり")
    await clickInside(mode==="normal"?"続けて依頼する":"注意点を添えて")
    const editor=ui.container.querySelector("li textarea")!
    assert.ok(editor)
    const formText=()=>editor.closest("section")!.textContent!
    assert.match(formText(),/依頼対象/)
    if (mode==="none" || mode==="unknown") {
      assert.match(formText(),/添付 0件/)
      assert.match(formText(),/タイトルと本文は添付しません/)
      assert.doesNotMatch(formText(),/保存済みの内容をBotへ渡します|添付 1件/)
    } else {
      assert.match(formText(),/添付 1件/)
      if (mode!=="body") {
        assert.match(formText(),/タイトルのみ/)
        assert.doesNotMatch(formText(),/保存済みの内容をBotへ渡します/)
      }
    }
    if (mode==="normal") assert.equal(editor.value,"")
    else assert.match(editor.value,/見出し[\s\S]*前稿だけ参照する/)
    if (mode==="revision" || mode==="offline") {
      if (mode==="offline") ui.setHistoryStatus(404)
      else {
        ui.holdA(true)
        globalThis.__botHistoryPatch={...row,result_title:"新稿",draft_check:undefined}
      }
      await ui.click("履歴を再取得")
      assert.equal(ui.container.querySelector("li textarea"),null)
      assert.doesNotMatch(visibleText(ui.container),/旧稿|見出しの指定|注意点を添えて/)
      await ui.releaseA()
      assert.doesNotMatch(visibleText(ui.container),/旧稿|見出しの指定|注意点を添えて/)
      if (mode==="revision") assert.match(visibleText(ui.container),/新稿/)
      assert.equal(ui.calls.filter(c=>c.method==="POST").length,0)
      return
    }
    if (mode==="refresh") {
      globalThis.__botHistoryPatch={...row,result_available:false,result_href:null,result_title:null,draft_check:undefined}
      await ui.click("依頼する")
      await ui.click("履歴一覧")
      assert.ok(!ui.container.querySelector("li textarea"))
      assert.doesNotMatch(visibleText(ui.container),/旧稿|見出しの指定/)
      return
    }
    if (mode==="expand") await act(async()=>ui.container.querySelector('li input[type="checkbox"][aria-label="タスクのタイトルと本文を添付する"]')!.click())
    if (mode==="body" || mode==="expand") assert.match(formText(),/保存済みの目的・判断・問題・成果・説明/)
    await act(async()=>{
      Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype,"value")!.set!.call(editor,"編集済み。前稿だけ参照する")
      editor.dispatchEvent(new win.Event("input",{bubbles:true}))
    })
    await clickInside("この内容でBotに依頼する")
    const posts=ui.calls.filter(c=>c.method==="POST" && c.path==="/api/v1/bot/requests")
    assert.equal(posts.length,1)
    const body=JSON.parse(posts[0].body)
    assert.equal(body.instruction,"編集済み。前稿だけ参照する")
    assert.equal(body.connection_id,connectionId)
    assert.equal(body.reply_to_request_id,requestId)
    assert.equal(body.reference_document_ids,undefined)
    assert.equal(body.include_source_text,mode!=="none" && mode!=="unknown")
    assert.equal(!!body.include_task_body,mode==="body" || mode==="expand")
    assert.equal(!!body.expand_source_attachment,mode==="expand")
  } finally {
    await ui.close()
    delete globalThis.__botTaskHistoryPage
    delete globalThis.__botHistoryPatch
  }
})

const midnightJst = Date.parse("2026-12-30T15:00:00Z")
for (const [mode,change] of [
  ["続けて依頼する","利用者"], ["注意点を添えてやり直しを依頼","利用者"], ["出し直す","利用者"], ["旧履歴から出し直す","利用者"],
  ["続けて依頼する","午前0時"], ["注意点を添えてやり直しを依頼","画面復帰"], ["出し直す","翌日再取得"],
]) {
  test("利用上限の通知は履歴の再取得後も本人だけに残る " + mode + change, async t => {
    if (change !== "利用者") t.mock.timers.enable({apis:["Date","setTimeout"], now:midnightJst-1000})
    const reissue = mode.includes("出し直す")
    const threaded = !mode.startsWith("旧")
    const chosen = "22222222-2222-4222-8222-222222222222"
    if (reissue) assigneeEntry(t, { connection_id:null, connection_stale:true })
    const row = item("前稿だけ参照する", {
      ...(threaded ? {conversation_id:requestId} : {}), source_id:"1", connection_id:chosen, source_attachment:"title",
      ...(reissue ? {connection_disconnected:true} : {
        state:"completed", result_href:"/documents/99", result_available:true, result_title:"前稿",
        draft_check:{state:"done",items:{heading:"attention"}},
      }),
    })
    globalThis.__botTaskHistoryPage = {requests:[row],truncated:false}
    globalThis.__botHistoryPatch = row
    const ui=await mount(createElement(BotRequestPanel,{sourceKind:"task",sourceId:"1"}),{
      checkReply:!reissue, usageLimited:true, usageDay:change==="利用者"?undefined:"2026-12-30", previewConnections:[{id:chosen, client_name:"候補", can_draft:true}],
    })
    const notice=/今日の上限に達したため簡易版で動いています/
    try {
      await ui.click("履歴一覧")
      if (threaded) await act(async()=>ui.container.querySelector("li button").click())
      else await ui.click("依頼の履歴")
      await ui.click(reissue ? "出し直す" : mode)
      if (reissue) {
        const select=ui.container.querySelector('select[name="task_bot"]')!
        await act(async()=>{select.value=chosen; select.dispatchEvent(new win.Event("change",{bubbles:true}))})
      }
      await enterInstruction(ui.container, "確認してからやり直す")
      const count=()=>ui.calls.filter(c=>c.method==="GET" && c.path==="/api/v1/bot/requests").length
      const before=count()
      await ui.click("この内容でBotに依頼する")
      assert.ok(count()>before)
      assert.equal(ui.container.querySelector("li textarea"),null)
      assert.match(visibleText(ui.container),notice)
      await ui.click(threaded ? "履歴を再取得" : "状態を再確認")
      assert.match(visibleText(ui.container),notice)
      assert.equal(ui.calls.filter(c=>c.method==="POST" && c.path==="/api/v1/bot/requests").length,1)
      if (change === "利用者") await ui.switchToB()
      else if (change === "午前0時") await act(async()=>t.mock.timers.tick(1000))
      else {
        t.mock.timers.setTime(midnightJst)
        if (change === "画面復帰") await act(async()=>{window.dispatchEvent(new win.Event("pageshow"))})
        else await ui.click("履歴を再取得")
      }
      assert.doesNotMatch(ui.container.textContent??"",notice)
    } finally {
      await ui.close()
      delete globalThis.__botTaskHistoryPage
      delete globalThis.__botHistoryPatch
      delete globalThis.__botHistoryReady
    }
  })
}

for (const late of [false,true]) test("利用上限の通知は新規依頼の日付を越えて表示しない 遅延=" + late, async t => {
  t.mock.timers.enable({apis:["Date","setTimeout"], now:midnightJst-1000})
  const ui = await mount(createElement(BotRequestPanel, {sourceKind:"task",sourceId:"1"}), {
    holdSave:late, usageLimited:true, usageDay:"2026-12-30",
  })
  try {
    await ui.click("Botに頼む")
    await enterInstruction(ui.container)
    await ui.click("この内容でBotに依頼する")
    if (!late) assert.match(visibleText(ui.container),/今日の上限/)
    t.mock.timers.setTime(midnightJst)
    if (late) await ui.releaseSave()
    else await act(async()=>{document.dispatchEvent(new win.Event("visibilitychange"))})
    assert.match(visibleText(ui.container),/依頼を保存しました/)
    assert.doesNotMatch(visibleText(ui.container),/今日の上限/)
  } finally {await ui.close()}
})

test("利用上限の通知と下書きの点検結果は利用者を切り替えると消える", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: midnightJst - 1000 })
  const row = item("確認", {
    state: "completed", result_href: "/documents/99", result_available: true, result_title: "前稿",
    conversation_id: requestId, draft_check: { state: "done", items: { heading: "attention" },
      usage_limited: true, usage_day: "2026-12-30" },
  })
  globalThis.__botTaskHistoryPage = { requests: [row], truncated: false }
  globalThis.__botHistoryPatch = row
  const ui = await mount(createElement(BotRequestPanel, { sourceKind: "task", sourceId: "1" }))
  try {
    await ui.click("履歴一覧")
    await act(async () => ui.container.querySelector("li button").click())
    assert.match(visibleText(ui.container), /今日の上限/)
    await ui.switchToB()
    assert.doesNotMatch(ui.container.textContent!, /今日の上限|点検 注意あり|前稿/)
  } finally {
    await ui.close()
    delete globalThis.__botTaskHistoryPage
    delete globalThis.__botHistoryPatch
  }
})
