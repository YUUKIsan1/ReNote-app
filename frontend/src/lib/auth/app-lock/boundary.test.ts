import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { build, stop } from "esbuild"
import { Window } from "happy-dom"
import { enableLock } from "./store.ts"

test("a late session lookup cannot uncover the new account after a public detour or history return", async t => {
  const win = new Window()
  const dir = mkdtempSync(join(tmpdir(), "app-lock-"))
  const outfile = join(dir, "boundary.cjs")
  t.after(() => { stop(); rmSync(dir, { recursive: true, force: true }) })
  Object.assign(globalThis, { window: win, document: win.document, Event: win.Event, IS_REACT_ACT_ENVIRONMENT: true })
  const initial = Promise.withResolvers<string>()
  const auth = {
    onAuthStateChange(listener: (event: string, session: { user: { id: string } }) => void) {
      this.signIn = id => listener("SIGNED_IN", { user: { id } })
      return { data: { subscription: { unsubscribe() {} } } }
    },
    signIn(id: string) { assert.fail("missing session listener for " + id) },
  }
  Object.assign(win, { auth, initial: initial.promise })
  const require = createRequire(import.meta.url)
  const mocks = {
    "next/navigation": "export const usePathname = () => window.path",
    "@/lib/api/client": "export const readFreshBrowserSessionUserId = () => window.initial",
    "@/lib/supabase/client": "export const createSupabaseBrowserClient = () => ({auth: window.auth})",
    "./AppLockScreen": "export const AppLockScreen = ({view}) => view.owner",
  }
  await build({
    absWorkingDir: fileURLToPath(new URL("../../../../", import.meta.url)),
    entryPoints: ["src/components/security/AppLockBoundary.tsx"], outfile, platform: "node", bundle: true,
    plugins: [{ name: "lock-boundary", setup(b) {
      b.onResolve({ filter: /^react(\/|$)/ }, a => ({ path: require.resolve(a.path), external: true }))
      b.onResolve({ filter: /.*/ }, a => Object.hasOwn(mocks, a.path) ? { path: a.path, namespace: "mock" } : undefined)
      b.onLoad({ filter: /.*/, namespace: "mock" }, a => ({ contents: mocks[a.path as keyof typeof mocks] }))
    } }],
  })
  const { AppLockBoundary } = require(outfile)
  const { act, createElement } = require("react")
  const root = require("react-dom/client").createRoot(win.document.body)
  t.after(async () => {
    try { await act(async () => root.unmount()) } finally { await win.happyDOM.close() }
  })
  const visit = async (path: string) => {
    Object.assign(win, { path })
    await act(async () => root.render(createElement(AppLockBoundary, null, "content")))
  }
  const check = (covered: boolean, privateRoute = true) => {
    const surface = win.document.body.firstElementChild!
    assert.equal(surface.textContent, "content")
    assert.equal(surface.hasAttribute("data-lock-surface"), privateRoute)
    assert.equal(surface.hasAttribute("data-lock-covered"), covered)
    assert.equal(surface.hasAttribute("inert"), covered)
    assert.equal(surface.getAttribute("aria-hidden"), covered ? "true" : null)
  }
  await enableLock("current", "1024")
  await visit("/~offline")
  check(true)
  await act(async () => auth.signIn("current"))
  assert.match(win.document.body.textContent!, /current/)
  await act(async () => initial.resolve("previous"))
  check(true)
  await visit("/t/example")
  check(false, false)
  await visit("/share")
  check(true)
  const html = win.document.documentElement
  await act(async () => { win.dispatchEvent(new win.Event("pagehide")) })
  assert.equal(html.hasAttribute("data-lock-away"), true)
  await act(async () => { win.dispatchEvent(new win.Event("pageshow")) })
  assert.equal(html.hasAttribute("data-lock-away"), false)
  check(true)
  await act(async () => auth.signIn("previous"))
  check(false)
})
