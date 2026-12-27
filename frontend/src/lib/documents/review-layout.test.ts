import assert from "node:assert/strict"
import { after, test } from "node:test"
import { createRequire } from "node:module"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { build, stop } from "esbuild"
import { Window } from "happy-dom"

const frontend = fileURLToPath(new URL("../../../", import.meta.url))
const req = createRequire(import.meta.url)
const dir = mkdtempSync(join(tmpdir(), "review-layout-"))
const win = new Window({
  url: "https://app.example/s/ExampleShareToken1234567",
  width: 375,
  height: 812,
})
for (const key of [
  "window",
  "document",
  "navigator",
  "HTMLElement",
  "Element",
  "Node",
  "Event",
  "CustomEvent",
]) {
  Object.defineProperty(globalThis, key, {
    configurable: true,
    value: key === "window" ? win : win[key],
  })
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const sw = new win.EventTarget()
Object.defineProperty(win.navigator, "serviceWorker", {
  value: sw,
  configurable: true,
})
const owner = "locked-reader"
const items = ["private-failed", "private-conflict"].map((text, i) => ({
  userId: owner,
  id: i + 1,
  idempotencyKey: String(i + 1),
  path: "/api/v1/memos",
  body: JSON.stringify({ memo: { memo_text: text } }),
  failedAt: 1,
  conflict: i === 1,
}))
const state = (globalThis.__layout = {
  owner,
  user: async () => owner,
  items,
  reads: 0,
  updates: 0,
  flushes: 0,
  path: win.location.pathname,
})

// Keep the root layout, app lock, shell, splash, offline screen, outbox bar and review page real.
// Render all drawer children so a hidden trigger cannot mask a leaked preview.
const mocks = {
  "@/app/globals.css": "",
  "@/components/dashboard/CreateFab": "export const CreateFab=()=>null",
  "next/navigation": "export const usePathname=()=>globalThis.__layout.path",
  "next/link": "export default 'a'",
  "next/dynamic": "export default ()=>()=>null",
  "@/components/observability/SentryInit": "export const SentryInit=()=>null",
  "@/components/pwa/PwaProvider":
    "export const PwaProvider=({children})=>children",
  "@/components/common/ConfirmDialogProvider":
    "export const ConfirmDialogProvider=({children})=>children",
  "@/lib/navigation/history-guard": "",
  "@/components/layout/MobileAppChrome":
    "export const MobileHeader=()=>null,MobileNavigation=()=>null",
  "@/components/layout/Sidebar":
    "export const Sidebar=()=>null,TopBar=()=>null",
  "@/components/memos/QuickMemoProvider":
    "export const QuickMemoProvider=({children})=>children",
  "@/components/bot/BotRequestDockProvider":
    "export const BotRequestDockProvider=({children})=>children",
  "@/components/tasks/TaskPopupProvider":
    "export const TaskPopupProvider=({children})=>children",
  "@/components/onboarding/OnboardingGate":
    "export const OnboardingGate=({children})=>children",
  "@/lib/notifications-context":
    "export const NotificationsProvider=({children})=>children",
  "@/lib/auth/guest-gate":
    "export const GuestGateProvider=({children})=>children",
  "@/components/tasks/TaskCreateDock": "export const TaskCreateDock=()=>null",
  "@/components/journal/JournalReminderProvider":
    "export const JournalReminderProvider=({children})=>children",
  "@/lib/auth/sign-out-client": "export const signOutAndRedirect=async()=>{}",
  "@/lib/api/client":
    "export const readFreshBrowserSessionUserId=()=>globalThis.__layout.user()",
  "@/lib/api/document-review":
    "export const sendReviewComment=async()=>{throw Error('locked')}",
  "@/lib/supabase/client": `
    export const createSupabaseBrowserClient=()=>({auth:{onAuthStateChange(cb){
      cb('INITIAL_SESSION',{user:{id:globalThis.__layout.owner}})
      return {data:{subscription:{unsubscribe(){}}}}
    }}})`,
  "@/lib/pwa/outbox": `
    export const listOutbox=async()=>{const s=globalThis.__layout;s.reads++;return s.items}
    export const updateFailedOutbox=async()=>{globalThis.__layout.updates++;return false}
    // The standalone branch still imports the two actions separately.
    export {updateFailedOutbox as clearOutboxFailed, updateFailedOutbox as removeOutbox}`,
  "@/lib/pwa/outbox-sync": `
    export const flushUserOutbox=()=>{globalThis.__layout.flushes++}
    export const OUTBOX_CHANGED_EVENT='renote-outbox-changed',OUTBOX_FLUSHED_EVENT='renote-outbox-flushed'
    export const getSendingOutboxId=()=>null,loadConflict=()=>{},notifyOutboxChanged=()=>{}`,
  "@/lib/pwa/offline-views":
    "export const CACHE_NOTICE='cache-notice',rebaseConflict=()=>{}",
  "@heroui/react/drawer": `
    const Part=({children})=>children??null
    export const Drawer=Object.assign(Part,Object.fromEntries("Trigger Backdrop Content Dialog Handle CloseTrigger Header Heading Body".split(" ").map(k=>[k,Part])))`,
}
const outfile = join(dir, "layout.cjs")
await build({
  absWorkingDir: frontend,
  outfile,
  platform: "node",
  format: "cjs",
  bundle: true,
  logLevel: "silent",
  stdin: {
    resolveDir: frontend,
    loader: "tsx",
    contents: `
    export {act, createElement} from 'react'
    export {createRoot} from 'react-dom/client'
    export {default as RootLayout} from './src/app/layout'
    export {StartupSplash} from './src/components/layout/AppSplash'
    export {PublicReviewPage} from './src/components/documents/review/PublicReviewPage'
    export {OutboxStatusBar} from './src/components/common/OutboxStatusBar'
    export {enableLock} from './src/lib/auth/app-lock/store'`,
  },
  plugins: [
    {
      name: "review-layout",
      setup(b) {
        b.onResolve({ filter: /^(react|react-dom)(\/.*)?$/ }, (a) => ({
          path: req.resolve(a.path),
          external: true,
        }))
        b.onResolve({ filter: /.*/ }, (a) =>
          Object.hasOwn(mocks, a.path)
            ? { path: a.path, namespace: "mock" }
            : undefined,
        )
        b.onLoad({ filter: /.*/, namespace: "mock" }, (a) => ({
          contents: mocks[a.path],
          loader: "js",
          resolveDir: frontend,
        }))
      },
    },
  ],
})
const {
  act,
  createElement: h,
  createRoot,
  RootLayout,
  StartupSplash,
  PublicReviewPage,
  OutboxStatusBar,
  enableLock,
} = req(outfile)
after(() => {
  stop()
  win.happyDOM.close()
  rmSync(dir, { recursive: true, force: true })
})
const review = {
  title: "共有ドキュメント",
  body: "# Outline",
  author: { display_name: "Author" },
  updated_at: "2026-12-01T00:00:00Z",
  allow_comments: true,
  comments: [],
}
function layoutBody() {
  const children = h(PublicReviewPage, {
    review,
    slug: "ExampleShareToken1234567",
  })
  return RootLayout({ children }).props.children.find(
    (element) => element.type === "body",
  ).props.children
}
function mount(t) {
  const container = document.body.appendChild(document.createElement("div"))
  const root = createRoot(container)
  t.after(async () => {
    await act(() => root.unmount())
    container.remove()
  })
  return {
    container,
    render: (element) => act(async () => root.render(element)),
  }
}

test("locked review layout never reads, displays or flushes private failed and conflicting items", async (t) => {
  await enableLock(owner, "2431")
  const { container, render } = mount(t)
  state.path = "/projects"
  await render(h(OutboxStatusBar, { placement: "inline" }))
  assert.match(container.textContent, /private-failed/)
  assert.match(container.textContent, /private-conflict/)
  // Prove the private action reaches the spy before checking the public page.
  const discard = [...container.querySelectorAll("button")].find(
    (b) => b.textContent === "削除",
  )
  assert.ok(discard)
  await act(async () => discard.click())
  assert.equal(state.updates, 1)
  state.path = win.location.pathname
  state.reads = 0
  state.updates = 0
  await render(layoutBody())
  const comment = [...container.querySelectorAll("button")].find(
    (b) => b.textContent === "コメント",
  )
  await act(async () => comment.click())
  assert.match(container.textContent, /ロックを解除してコメントする/)
  const checkPrivate = () => {
    assert.match(container.textContent, /共有ドキュメント/)
    assert.ok(!container.querySelector(".app-splash"), "review covered by startup splash")
    assert.doesNotMatch(
      container.textContent,
      /private-failed|private-conflict|送信待ち|未同期|本文をコピー|最新を読み直す|削除|再送/,
    )
    assert.equal(state.reads, 0)
    assert.equal(state.updates, 0)
    assert.equal(state.flushes, 0)
  }
  checkPrivate()
  await act(async () => {
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      value: false,
    })
    win.dispatchEvent(new Event("offline"))
  })
  assert.match(container.textContent, /オフラインです/)
  checkPrivate()
  await act(async () => {
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      value: true,
    })
    win.dispatchEvent(new Event("online"))
    document.dispatchEvent(new Event("visibilitychange"))
    sw.dispatchEvent(
      new win.MessageEvent("message", {
        data: { type: "RENOTE_OUTBOX_FLUSH" },
      }),
    )
    win.dispatchEvent(new Event("renote-outbox-changed"))
    win.dispatchEvent(new Event("renote-outbox-flushed"))
    win.dispatchEvent(
      new win.StorageEvent("storage", {
        key: "renote-outbox-flushed",
        newValue: "1",
      }),
    )
  })
  assert.doesNotMatch(container.textContent, /オフラインです/)
  checkPrivate()
})

test("navigating to a review cancels an outbox read awaiting its owner", async (t) => {
  const { render } = mount(t)
  state.path = "/projects"
  state.reads = 0
  state.updates = 0
  state.flushes = 0
  let release
  state.user = () =>
    new Promise((resolve) => {
      release = resolve
    })
  await render(h(OutboxStatusBar, { placement: "inline" }))
  assert.ok(release)
  state.path = win.location.pathname
  state.user = async () => owner
  await render(layoutBody())
  await act(async () => release(owner))
  assert.equal(state.reads, 0)
  assert.equal(state.updates, 0)
  assert.equal(state.flushes, 0)
})

test("navigating to or from a review does not start a splash", async (t) => {
  const { container, render } = mount(t)
  const navigate = async (path) => {
    state.path = path
    await render(h(StartupSplash))
  }
  await navigate("/settings")
  assert.ok(container.querySelector(".app-splash"))
  await navigate(win.location.pathname)
  assert.ok(!container.querySelector(".app-splash"))

  await render(null)
  win.sessionStorage.clear()
  await navigate(win.location.pathname)
  await navigate("/settings")
  assert.ok(!container.querySelector(".app-splash"))
  assert.equal(win.sessionStorage.getItem("renote-splash-shown"), null)
})
