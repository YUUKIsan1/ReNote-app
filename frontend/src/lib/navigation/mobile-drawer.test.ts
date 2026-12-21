import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import { fileURLToPath } from "node:url"
import { build, stop } from "esbuild"
import { Window } from "happy-dom"
import { mobileDrawerSections } from "../../components/layout/mobile-drawer-items.ts"

const frontend = fileURLToPath(new URL("../../../", import.meta.url))
const dir = mkdtempSync(join(tmpdir(), "renote-drawer-"))
const outfile = join(dir, "drawer.cjs")
const req = createRequire(import.meta.url)
const win = new Window({ url: "https://app.example/me/posts" })
after(() => { stop(); win.happyDOM.close(); rmSync(dir, { recursive: true, force: true }) })

for (const key of ["document", "navigator", "HTMLElement", "HTMLButtonElement", "HTMLInputElement", "HTMLTextAreaElement",
  "Element", "Node", "NodeFilter", "Event", "KeyboardEvent", "MouseEvent", "CustomEvent", "MutationObserver",
  "ResizeObserver", "SVGElement", "HTMLAnchorElement", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame"])
  Object.defineProperty(globalThis, key, { value: win[key], configurable: true })
Object.assign(globalThis, { window: win, IS_REACT_ACT_ENVIRONMENT: true })

const mocks = {
  "next/navigation": "export const usePathname = () => window.location.pathname",
  "next/link": `export default function Link({onClick,prefetch,...props}) {
    return <a {...props} onClick={e => { e.preventDefault(); onClick?.(e) }} />
  }`,
  "@/lib/auth/guest-gate": "export const useGuestGate = () => ({ isGuest: window.location.search === '?guest' })",
  "@/lib/auth/sign-out-client": "export const signOutAndRedirect = async () => { throw Error() }",
  "@/hooks/useNotifications": "export const useNotifications = () => ({ unreadCount: 3 })",
  "@/lib/api/me": `
    export const fetchHeaderProfile = async () => ({initials: "RN", avatar_url: ""})
    export const fetchMeProfile = async () => {
      window.loads++
      if (window.location.search === "?fail") throw Error()
      return { display_name: "サンプル", username: window.location.search ? "" : "sample_note" }
    }`,
  "@/lib/api/projects": "export const fetchProjects = async () => []",
  "@/lib/api/tasks": "export const fetchTasks = async () => []",
  "@/lib/api/memos": "export const fetchMemos = async () => []",
  "@/lib/api/documents": "export const fetchDocuments = async () => []",
}
await build({
  absWorkingDir: frontend, outfile, platform: "node", jsx: "automatic", bundle: true,
  stdin: { resolveDir: frontend, loader: "tsx", contents: `
    export { act, createElement } from "react"
    export { createRoot } from "react-dom/client"
    export { MobileHeader } from "./src/components/layout/MobileAppChrome"
  ` },
  plugins: [{ name: "drawer-fixture", setup(b) {
    b.onResolve({ filter: /^(?:react|react-dom)(?:\/.*)?$/ }, a => ({ path: req.resolve(a.path), external: true }))
    b.onResolve({ filter: /.*/ }, a => Object.hasOwn(mocks, a.path) ? { path: a.path, namespace: "mock" } : undefined)
    b.onLoad({ filter: /.*/, namespace: "mock" }, a => ({ contents: mocks[a.path], loader: "tsx", resolveDir: frontend }))
  } }],
})
const { act, createElement, createRoot, MobileHeader } = req(outfile)
const dialog = () => document.querySelector('[role="dialog"][aria-modal="true"]')
const trigger = () => document.querySelector<HTMLButtonElement>('button[aria-label="メニューを開く"]')
const click = async (selector: string) => {
  const target = document.querySelector<HTMLElement>(selector)
  assert.ok(target, selector)
  await act(async () => target.click())
}
const open = () => click('button[aria-label="メニューを開く"]')

async function mount(t, path: string) {
  win.history.replaceState(null, "", path)
  win.loads = 0
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  t.after(async () => { await act(() => root.unmount()); host.remove() })
  const render = () => act(async () => root.render(createElement(MobileHeader)))
  await render()
  return render
}

test("利用できる項目だけを表示し、設定とログアウトを下段に置く", () => {
  assert.deepEqual(mobileDrawerSections.map(s => s.items.map(i => "action" in i ? i.action : i.href)), [
    ["search", "/inbox", "/me", "/posts", "/me/posts", "/memos", "/people"], ["/settings", "logout"],
  ])
})

test("ゲストは従来のロゴと無料登録だけ", async t => {
  await mount(t, "/?guest")
  assert.equal(trigger(), null)
  assert.equal(document.querySelector("header > a")?.getAttribute("href"), "/")
  assert.equal(document.querySelector("header button")?.textContent, "無料登録")
  assert.equal(win.loads, 0)
})

test("初回だけプロフィールを取得し、現在地と未読数を示してリンクで閉じる", async t => {
  await mount(t, "/me/posts")
  assert.equal(trigger()?.getAttribute("aria-haspopup"), "dialog")
  assert.equal(trigger()?.getAttribute("aria-expanded"), "false")
  assert.equal(document.querySelector("header > a")?.getAttribute("href"), "/dashboard")
  assert.equal(win.loads, 0)
  await open()
  assert.equal(trigger()?.getAttribute("aria-expanded"), "true")
  assert.match(dialog()?.textContent ?? "", /サンプル@sample_note/)
  assert.equal(dialog()?.querySelector("[href='/inbox']")?.getAttribute("aria-label"), "通知、未読 3 件")
  assert.deepEqual(Array.from(dialog()!.querySelectorAll("[aria-current]"), a => a.getAttribute("href")), ["/me/posts"])
  await click("nav a[href='/me/posts']")
  assert.equal(dialog(), null)
  await open()
  await click("a[aria-label='プロフィールを開く'][href='/me']")
  assert.equal(dialog(), null)
  assert.equal(win.loads, 1)
})

test("名前未設定では @ を出さず、閉じるボタン・戻る・経路変更で閉じる", async t => {
  const render = await mount(t, "/me?unnamed")
  await open()
  assert.ok(dialog()?.textContent?.includes("サンプル"))
  assert.ok(!dialog()?.textContent?.includes("@"))
  await click("button[aria-label='メニューを閉じる']")
  assert.equal(dialog(), null)
  await open()
  await act(async () => { win.dispatchEvent(new win.PopStateEvent("popstate")) })
  assert.equal(dialog(), null)
  await open()
  win.history.replaceState(null, "", "/inbox")
  await render()
  assert.equal(dialog(), null)
  win.history.replaceState(null, "", "/me")
  await render()
  assert.equal(dialog(), null)
})

test("プロフィール取得失敗でもイニシャルとナビゲーションを使える", async t => {
  await mount(t, "/memos?fail")
  await open()
  assert.equal(dialog()?.querySelector("a")?.textContent, "RN")
  assert.equal(dialog()?.querySelector('[aria-current="page"]')?.getAttribute("href"), "/memos")
  await click("nav a[href='/settings']")
  assert.equal(dialog(), null)
})

test("検索を選ぶとドロワーを閉じて既存のダイアログを開く", async t => {
  await mount(t, "/memos")
  await open()
  await click("nav button[aria-haspopup='dialog']")
  await act(async () => { await new Promise(resolve => win.requestAnimationFrame(resolve)) })
  assert.equal(dialog(), null)
  assert.ok(document.querySelector('dialog[open][aria-label="全体検索"]'))
  assert.equal(document.activeElement?.getAttribute("type"), "search")
})

test("ログアウトの確認を取り消せ、実行失敗時は再試行を案内する", async t => {
  await mount(t, "/me")
  await open()
  const press = async (label: string) => {
    const button = Array.from(dialog()!.querySelectorAll("button")).find(el => el.textContent === label)
    assert.ok(button)
    await act(async () => button.click())
  }
  await press("ログアウト")
  assert.match(dialog()!.textContent!, /ログアウトしますか？/)
  await press("キャンセル")
  assert.doesNotMatch(dialog()!.textContent!, /ログアウトしますか？/)
  await press("ログアウト")
  await press("ログアウト")
  assert.match(dialog()!.textContent!, /ログアウトできませんでした/)
})
