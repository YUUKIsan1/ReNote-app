import assert from "node:assert/strict"
import { after, test } from "node:test"
import { createRequire } from "node:module"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { emptyTaskCreateDraft, writeTaskCreateDraft } from "../tasks/create-draft.ts"

const frontend = fileURLToPath(new URL("../../../", import.meta.url))
const req = createRequire(join(frontend, "package.json"))
const { build, stop } = req("esbuild"), { Window } = req("happy-dom")
const dir = mkdtempSync(join(tmpdir(), "renote-mobile-keyboard-"))
const provider = (name: string) => `export const ${name}=({children})=>children;`
// Only the shell's surroundings are replaced. The navigation, FAB, draft dock, edit toolbar and toast are the real ones.
const mocks: Record<string, string> = {
  "next/link": "import React from 'react';export default function Link({children,prefetch,...p}){return React.createElement('a',p,children)}",
  "next/dynamic": "import React from 'react';export default function dynamic(load){let C;return function Dynamic(props){const [,set]=React.useState(0);React.useEffect(()=>{if(!C)void load().then(value=>{C=value;set(1)})},[]);return C?React.createElement(C,props):null}}",
  "next/navigation": "const router={push(){},replace(){}};const search=new URLSearchParams();export const useRouter=()=>router;export const usePathname=()=>window.location.pathname;export const useSearchParams=()=>search",
  "@/lib/supabase/env": "export const hasSupabasePublicEnv=()=>window.authConfigured!==false",
  "@/lib/supabase/client": `
    const session={user:{id:'fixture-owner'}}
    const listeners=new Set()
    window.authEvent=(event,value)=>listeners.forEach(fn=>fn(event,value))
    export const createSupabaseBrowserClient=()=>{if(window.authInitFails)throw Error("auth unavailable");return {auth:{
      getSession:async()=>({data:{session:await(window.pendingSession??session)}}),
      onAuthStateChange(fn){listeners.add(fn);return{data:{subscription:{unsubscribe(){listeners.delete(fn)}}}}}
    }}}
  `,
  "@/lib/api/client": "export class ApiException extends Error{};export const readBrowserSessionUserId=async()=>'fixture-owner';export const readFreshBrowserSessionUserId=readBrowserSessionUserId;export const apiFetchForOwner=async()=>{throw new Error('offline')}",
  "@/components/layout/Sidebar": "export const Sidebar=()=>null;export const TopBar=()=>null",
  "@/components/layout/MobileDrawer": "export const MobileDrawer=()=>null",
  "@/components/glass/Glass": "export const GlassHighlight=()=>null;export const SelectionLens=()=>null",
  "@/components/memos/QuickMemoProvider": `${provider("QuickMemoProvider")}export const useQuickMemo=()=>({openQuickMemo(){},projectScope:null})`,
  "@/components/bot/BotRequestDockProvider": provider("BotRequestDockProvider"),
  "@/components/tasks/TaskPopupProvider": provider("TaskPopupProvider"),
  "@/components/onboarding/OnboardingGate": provider("OnboardingGate"),
  "@/lib/notifications-context": provider("NotificationsProvider"),
  "@/components/journal/JournalReminderProvider": provider("JournalReminderProvider"),
  "@/components/common/OutboxStatusBar": "export const OutboxStatusBar=()=>null",
}
await build({ absWorkingDir: frontend, outfile: join(dir, "fixture.cjs"), platform: "node", format: "cjs", bundle: true, logLevel: "silent",
  stdin: { resolveDir: frontend, loader: "ts", contents: "export{act,createElement}from'react';export{createRoot}from'react-dom/client';export{AppShell}from'./src/components/layout/AppShell';export{BotInboxSection}from'./src/components/dashboard/BotInboxSection';export{DocumentEditToolbar}from'./src/components/documents/DocumentEditToolbar'" },
  plugins: [{ name: "mobile-keyboard-boundaries", setup(b) {
    b.onResolve({ filter: /^(react|react-dom)(\/.*)?$/ }, a => ({ path: req.resolve(a.path), external: true }))
    b.onResolve({ filter: /.*/ }, a => Object.hasOwn(mocks, a.path) ? { path: a.path, namespace: "mock" } : undefined)
    b.onLoad({ filter: /.*/, namespace: "mock" }, a => ({ contents: mocks[a.path], loader: "js", resolveDir: frontend }))
  } }] })

const win = new Window({ url: "https://app.example/dashboard", width: 375, height: 812 })
const viewport = Object.assign(new win.EventTarget(), { width: 375, height: 812, scale: 1, offsetTop: 0 })
Object.defineProperty(win, "visualViewport", { configurable: true, value: viewport })
for (const name of ["document", "navigator", "HTMLElement", "HTMLInputElement", "Element", "Node", "Event", "history", "location", "sessionStorage", "localStorage"]) Object.defineProperty(globalThis, name, { configurable: true, value: win[name] })
Object.defineProperty(globalThis, "window", { configurable: true, value: win })
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const { act, createElement: h, createRoot, AppShell, BotInboxSection, DocumentEditToolbar } = req(join(dir, "fixture.cjs"))
after(() => { stop(); win.happyDOM.close(); rmSync(dir, { recursive: true, force: true }) })

function keyboardCss() {
  const css = readFileSync(join(frontend, "src/app/globals.css"), "utf8")
  const start = css.lastIndexOf("@media", css.indexOf("[data-keyboard-open]"))
  let depth = 0
  for (let i = css.indexOf("{", start); i < css.length; i++) {
    if (css[i] === "{") depth++
    else if (css[i] === "}" && --depth === 0) return css.slice(start, i + 1)
  }
  throw Error("keyboard styles not found")
}

async function fixture(t, width: number) {
  win.happyDOM.setViewport({ width, height: 812 })
  Object.assign(viewport, { width, height: 812 })
  writeTaskCreateDraft({ ...emptyTaskCreateDraft(), title: "合成の下書き" }, "fixture-owner", sessionStorage)
  const style = document.createElement("style"); style.textContent = keyboardCss(); document.head.append(style)
  const container = document.createElement("div"); document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await act(async () => root.unmount()); container.remove(); style.remove(); sessionStorage.clear(); localStorage.removeItem("renote.task.create-draft.epoch") })
  const inbox = { items: [{ id: "r1", source_kind: "task", source_id: "1", source_href: "/tasks/1", source_title: "対象", result_href: null, result_title: "合成の結果", completed_at: "2026-12-03T00:00:00Z", bot_name: "合成Bot", task: null }], count: 1, limit: 20, next_cursor: null }
  await act(async () => root.render(h(AppShell, null,
    h("textarea", { "aria-label": "本文" }),
    h(BotInboxSection, { initial: inbox }),
    h(DocumentEditToolbar, { submitting: false, textareaRef: { current: null }, value: "", onChange() {} }),
  )))
  const flush = () => act(async () => new Promise(resolve => setTimeout(resolve, 20)))
  await flush()
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label^="OK："]')!.click())
  await act(async () => { win.dispatchEvent(new win.Event("pagehide")) }) // Sends the pending OK at once; it fails and shows the toast.
  await flush()
  const find = (selector: string) => { const element = container.querySelector<HTMLElement>(selector); assert.ok(element, selector); return element }
  const css = (selector: string) => win.getComputedStyle(find(selector))
  const resize = (height: number) => act(async () => { viewport.height = height; viewport.dispatchEvent(new win.Event("resize")) })
  return { find, css, resize, field: find('textarea[aria-label="本文"]'),
    toolbarBottom: () => find('button[aria-label="見出し"]').closest<HTMLElement>(".fixed")!.style.bottom,
    open: () => container.querySelector("[data-keyboard-open]") !== null }
}

const NAV = '[data-mobile-chrome="nav"]', DOCK = ".task-create-dock", FAB = "[data-create-fab]", TOAST = "[data-home-toast]"
const REST = "calc(4.5rem + env(safe-area-inset-bottom))"

test("typing on a phone hides the fixed controls, lowers the toolbar and lifts the toast; closing restores them", async t => {
  const f = await fixture(t, 375)
  const assertResting = () => {
    assert.equal(f.open(), false)
    for (const selector of [NAV, DOCK]) assert.notEqual(f.css(selector).visibility, "hidden", selector)
    assert.notEqual(f.css(FAB).opacity, "0")
    assert.notEqual(f.css(TOAST).bottom, "auto")
    assert.equal(f.toolbarBottom(), REST)
  }
  assertResting()

  f.field.focus()
  await f.resize(476)
  assert.equal(f.open(), true)
  for (const selector of [NAV, DOCK]) assert.equal(f.css(selector).visibility, "hidden", selector)
  assert.equal(f.css(FAB).opacity, "0")
  assert.equal(f.css(FAB).pointerEvents, "none")
  assert.notEqual(f.css(FAB).visibility, "hidden", "focus can still return to the button")
  assert.equal(f.css(TOAST).bottom, "auto")
  assert.notEqual(f.css(TOAST).visibility, "hidden", "the message stays readable")
  assert.equal(f.toolbarBottom(), "336px", "sits on the keyboard when only the visual viewport shrinks")

  f.field.blur()
  await f.resize(476)
  assert.equal(f.css(NAV).visibility, "hidden", "no jump while the keyboard is still closing")

  await f.resize(812)
  assertResting()
})

test("when the whole page shrinks with the keyboard, the toolbar sits at the bottom edge", async t => {
  const f = await fixture(t, 375)
  f.field.focus()
  win.happyDOM.setViewport({ width: 375, height: 476 })
  await f.resize(476)
  assert.equal(f.css(NAV).visibility, "hidden")
  assert.equal(f.toolbarBottom(), "0px")
})

test("a wide screen keeps its controls when the window gets shorter while typing", async t => {
  const f = await fixture(t, 1280)
  f.field.focus()
  await f.resize(476)
  for (const selector of [NAV, DOCK]) assert.notEqual(f.css(selector).visibility, "hidden", selector)
  assert.notEqual(f.css(FAB).opacity, "0")
  assert.notEqual(f.css(TOAST).bottom, "auto")
})

async function draftShell(t) {
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => {
    await act(async () => root.unmount())
    container.remove()
    sessionStorage.clear()
    localStorage.removeItem("renote.task.create-draft.epoch")
    delete window.authConfigured
    delete window.authInitFails
    delete window.pendingSession
  })
  const show = async (path: string) => {
    history.replaceState(null, "", path)
    await act(async () => root.render(h(AppShell, null, "画面")))
  }
  return { container, show }
}

test("the task dock rechecks the owner after login, ignores stale reads and purges foreign drafts", async t => {
  const { container, show } = await draftShell(t)
  const key = "renote.task.create-draft"
  sessionStorage.setItem(key, JSON.stringify({ title: "旧下書き" }))
  await show("/dashboard")
  assert.ok(!container.querySelector(DOCK))
  assert.equal(sessionStorage.getItem(key), null)
  await act(async () => { writeTaskCreateDraft({ ...emptyTaskCreateDraft(), title: "作業A" }, "fixture-owner", sessionStorage) })
  assert.match(container.querySelector(DOCK)!.textContent, /作業A/)
  await show("/login")
  let finish
  window.pendingSession = new Promise(resolve => { finish = resolve })
  await show("/dashboard")
  assert.ok(!container.querySelector(DOCK))
  await act(async () => window.authEvent("SIGNED_IN", { user: { id: "second" } }))
  await act(async () => finish({ user: { id: "fixture-owner" } }))
  assert.ok(!container.querySelector(DOCK))
  assert.equal(sessionStorage.getItem(key), null)
  await act(async () => { writeTaskCreateDraft({ ...emptyTaskCreateDraft(), title: "作業B" }, "second", sessionStorage) })
  assert.match(container.querySelector(DOCK)!.textContent, /作業B/)
  await show("/login")
  await act(async () => window.authEvent("SIGNED_OUT", null))
  assert.ok(!container.querySelector(DOCK))
  assert.equal(sessionStorage.getItem(key), null)
})

test("a cached page must recheck the session before showing a task draft again", async t => {
  const { container, show } = await draftShell(t)
  writeTaskCreateDraft({ ...emptyTaskCreateDraft(), title: "作業A" }, "fixture-owner")
  await show("/dashboard")
  assert.match(container.querySelector(DOCK)!.textContent, /作業A/)
  const transition = (name: string) => act(async () => {
    win.dispatchEvent(Object.assign(new win.Event(name), { persisted: true }))
  })
  let finish
  window.pendingSession = new Promise(resolve => { finish = resolve })
  await transition("pagehide")
  assert.ok(!container.querySelector(DOCK))
  await transition("pageshow")
  assert.ok(!container.querySelector(DOCK))
  await act(async () => finish({ user: { id: "second" } }))
  assert.ok(!container.querySelector(DOCK))
  assert.equal(sessionStorage.getItem("renote.task.create-draft"), null)
})

test("a missed sign-out expires the tab's stored task even on the login page and after history restoration", async t => {
  const { show, container } = await draftShell(t)
  const key = "renote.task.create-draft"
  const draft = { ...emptyTaskCreateDraft("12"), title: "作業", sourceMemoText: "説明", checklist: ["確認"] }
  writeTaskCreateDraft(draft, "fixture-owner")
  // No auth or storage event is delivered while this tab is on another origin.
  localStorage.setItem(key + ".epoch", "logout")
  window.authConfigured = false
  await show("/login")
  assert.equal(sessionStorage.getItem(key), null)
  await show("/dashboard")
  assert.ok(!container.querySelector(DOCK))

  await act(async () => { writeTaskCreateDraft(draft, "fixture-owner") })
  assert.ok(container.querySelector(DOCK))
  await show("/s/example")
  localStorage.setItem(key + ".epoch", "withdrawal")
  await act(async () => { win.dispatchEvent(Object.assign(new win.Event("pageshow"), { persisted: true })) })
  assert.equal(sessionStorage.getItem(key), null)
  await show("/dashboard")
  assert.ok(!container.querySelector(DOCK))
})

test("transient auth errors and an unavailable public auth client do not discard a current draft", async t => {
  const { show, container } = await draftShell(t)
  writeTaskCreateDraft({ ...emptyTaskCreateDraft(), title: "作業" }, "fixture-owner")
  window.authInitFails = true
  await show("/s/example")
  assert.match(container.textContent, /画面/)
  window.authInitFails = false
  window.pendingSession = Promise.resolve(null)
  await show("/dashboard")
  assert.ok(!container.querySelector(DOCK))
  await act(async () => window.authEvent("SIGNED_IN", { user: { id: "fixture-owner" } }))
  assert.match(container.querySelector(DOCK)!.textContent, /作業/)
})

test("a live tab drops an expired draft but a delayed event cannot remove a new one", async t => {
  const { show, container } = await draftShell(t)
  const draft = { ...emptyTaskCreateDraft(), title: "作業" }
  const key = "renote.task.create-draft"
  const changed = () => act(async () => {
    win.dispatchEvent(new win.StorageEvent("storage", { key: key + ".epoch" }))
  })
  writeTaskCreateDraft(draft, "fixture-owner")
  await show("/dashboard")
  assert.ok(container.querySelector(DOCK))
  localStorage.setItem(key + ".epoch", "logout")
  await changed()
  assert.equal(sessionStorage.getItem(key), null)
  assert.ok(!container.querySelector(DOCK))
  await act(async () => { writeTaskCreateDraft(draft, "fixture-owner") })
  await changed()
  assert.ok(container.querySelector(DOCK))
})
