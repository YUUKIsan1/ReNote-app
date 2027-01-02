import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import { setPostsEnabled } from "../../test/posts-flag.ts"
import { fileURLToPath } from "node:url"
import { build, stop } from "esbuild"
import { Window } from "happy-dom"

const frontend = fileURLToPath(new URL("../../", import.meta.url))
const req = createRequire(import.meta.url)
const dir = mkdtempSync(join(tmpdir(), "renote-mascot-"))
const outfile = join(dir, "fixture.cjs")
const win = new Window({ url: "https://example.test/dashboard" })
const previous = process.env.NEXT_PUBLIC_MASCOT_ENABLED
after(() => {
  if (previous === undefined) delete process.env.NEXT_PUBLIC_MASCOT_ENABLED
  else process.env.NEXT_PUBLIC_MASCOT_ENABLED = previous
  stop()
  win.happyDOM.close()
  rmSync(dir, { recursive: true, force: true })
})

const mocks = {
  "next/image": "export default function Image({src,alt}) { return <img src={src} alt={alt}/> }",
  "next/link": "export default function Link(props) { return <a {...props}/> }",
  "next/navigation": `
    export const actions = []
    export const useRouter = () => ({ push: path => actions.push(path) })
    export const usePathname = () => window.location.pathname
    export const useSearchParams = () => new URLSearchParams()
    export const redirect = () => { throw Error("unexpected redirect") }
  `,
  "@/lib/auth/guest-gate": "export const useGuestGate = () => ({ isGuest: false })",
  "@/components/memos/QuickMemoProvider": `
    import { actions } from "next/navigation"
    export const useQuickMemo = () => ({ openQuickMemo: () => actions.push("memo") })
  `,
  "@/lib/supabase/env": "export const hasSupabasePublicEnv = () => true",
  "@/lib/supabase/server": "export const createSupabaseServerClient = () => ({ auth: { getUser: async () => ({ data: { user: null } }) } })",
  "@/components/auth/EmailAuthForm": "export const EmailAuthForm = () => null",
  "@/components/auth/GoogleLoginButton": "export const GoogleLoginButton = () => null",
}
await build({
  absWorkingDir: frontend, outfile, platform: "node", jsx: "automatic", bundle: true,
  stdin: { resolveDir: frontend, loader: "tsx", contents: `
    import { renderToStaticMarkup } from "react-dom/server"
    import { actions } from "next/navigation"
    import Login from "./src/app/login/page"
    import { AppSplash } from "./src/components/layout/AppSplash"
    import { BotRequestDockContext } from "./src/components/bot/BotRequestDockContext"
    import { CreateFab } from "./src/components/dashboard/CreateFab"
    export { actions }
    export { act } from "react"
    export { createRoot } from "react-dom/client"
    export const login = async (mode, next) => renderToStaticMarkup(await Login({ searchParams: Promise.resolve({ mode, next }) }))
    export const splash = () => renderToStaticMarkup(<AppSplash />)
    export const fab = calendarDay => (
      <BotRequestDockContext.Provider value={{ open: () => actions.push("bot"), dialogId: "dock" }}>
        <CreateFab calendarDay={calendarDay} />
      </BotRequestDockContext.Provider>
    )
  ` },
  plugins: [{ name: "mascot-fixture", setup(b) {
    b.onResolve({ filter: /^(?:react|react-dom)(?:\/.*)?$/ }, a => ({ path: req.resolve(a.path), external: true }))
    b.onResolve({ filter: /.*/ }, a => Object.hasOwn(mocks, a.path) ? { path: a.path, namespace: "mock" } : undefined)
    b.onLoad({ filter: /.*/, namespace: "mock" }, a => ({ contents: mocks[a.path], loader: "tsx", resolveDir: frontend }))
  } }],
})
Object.assign(globalThis, { window: win, document: win.document, Node: win.Node, IS_REACT_ACT_ENVIRONMENT: true })
const { act, createRoot, actions, login, splash, fab } = req(outfile)

test("投稿停止時はプロフィールからのログインで投稿一覧を案内しない", async t => {
  setPostsEnabled(t, false)
  const profile = await login(undefined, "/u/sample")
  assert.match(profile, /href="\/u\/sample"/)
  assert.doesNotMatch(profile, /投稿へ戻る/)
  assert.doesNotMatch(await login(undefined, "/posts/manage"), /href="\/posts"|投稿へ戻る/)
  process.env.NEXT_PUBLIC_POSTS_ENABLED = "true"
  assert.match(await login(undefined, "/posts/manage"), /投稿へ戻る/)
})

for (const enabled of [false, true]) {
  test(`公開投稿からログインしたときの戻り先と文言 (posts=${enabled})`, async t => {
    setPostsEnabled(t, enabled)
    const html = await login(undefined, "/p/sample?from=me")
    const host = document.createElement("div")
    host.innerHTML = html
    const back = host.querySelector('a[href="/p/sample?from=me"]')
    assert.equal(back?.textContent.trim(), enabled ? "投稿へ戻る" : "元のページへ戻る")
  })

  test(`login, splash and creation menu with mascot ${enabled ? "enabled" : "unset"}`, async t => {
    if (enabled) process.env.NEXT_PUBLIC_MASCOT_ENABLED = "true"
    else delete process.env.NEXT_PUBLIC_MASCOT_ENABLED
    for (const mode of [undefined, "login", "signup"]) {
      const html = await login(mode)
      assert.equal(html.includes("/login-mascot.png"), enabled)
      assert.match(html, /思考を簡単に整理・管理しよう/)
    }
    const startup = splash()
    assert.equal(startup.includes("/brand/splash-hero.png"), enabled)
    assert.match(startup, /思考を、次の行動へ。/)
    assert.match(startup, /app-splash-progress-fill/)
    assert.match(startup, /YOUR IDEAS. IN ACTION./)

    const preloads: string[] = []
    let blink: (() => void) | undefined
    win.Image = class { set src(path: string) { preloads.push(path) } }
    win.requestIdleCallback = callback => { callback(); return 1 }
    win.cancelIdleCallback = () => {}
    win.setInterval = callback => { blink = callback; return 1 }
    win.clearInterval = () => { blink = undefined }
    const container = win.document.createElement("div")
    win.document.body.append(container)
    const root = createRoot(container)
    t.after(async () => { await act(() => root.unmount()); container.remove() })
    actions.length = 0
    win.history.replaceState(null, "", "/dashboard")
    await act(() => root.render(fab()))
    const button = container.querySelector('button[aria-haspopup="menu"]')!
    for (const size of ["h-14", "w-14"]) assert.ok(button.classList.contains(size))
    assert.equal(button.classList.contains("rounded-full"), !enabled)
    const image = () => button.querySelector("img")?.getAttribute("src")
    const click = async node => act(() => node.click())
    assert.equal(button.getAttribute("aria-label"), enabled ? "マスコットメニュー" : "操作メニューを開く")
    assert.deepEqual(preloads, enabled ? ["/brand/mascot-blink.webp"] : [])
    assert.equal(Boolean(blink), enabled)
    if (enabled) {
      assert.equal(image(), "/brand/mascot-idle.webp")
      await act(() => blink!())
      assert.equal(image(), "/brand/mascot-blink.webp")
    } else {
      assert.equal(image(), undefined)
      assert.ok(button.querySelector("svg.lucide-plus"))
    }
    await click(button)
    assert.equal(image(), enabled ? "/brand/mascot-wave.webp" : undefined)
    if (!enabled) assert.ok(button.querySelector("svg.lucide-x"))
    const items = () => [...container.querySelectorAll('[role="menuitem"]')]
    assert.equal(win.document.activeElement, items()[0])
    await act(() => { win.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape" })) })
    assert.equal(win.document.activeElement, button)
    assert.equal(button.getAttribute("aria-expanded"), "false")
    for (const label of ["Botに頼む", "メモ", "予定を作成"]) {
      await click(button)
      await click(items().find(node => node.textContent === label))
    }
    win.history.replaceState(null, "", "/calendar")
    await act(() => root.render(fab("2026-05-12")))
    for (const label of ["予定を追加", "Meet調整"]) {
      await click(button)
      await click(items().find(node => node.textContent === label))
    }
    assert.deepEqual(actions, ["bot", "memo", "/calendar/events/new",
      "/calendar/events/new?date=2026-05-12", "/calendar/meet/new?date=2026-05-12"])
    if (!enabled) assert.deepEqual(preloads, [])
  })
}
