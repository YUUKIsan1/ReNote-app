import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import { fileURLToPath } from "node:url"
import { build, stop } from "esbuild"
import { Window } from "happy-dom"

const frontend = fileURLToPath(new URL("../../../", import.meta.url))
const dir = mkdtempSync(join(tmpdir(), "renote-sidebar-"))
const outfile = join(dir, "sidebar.cjs")
const req = createRequire(import.meta.url)
const win = new Window()
after(() => { stop(); win.happyDOM.close(); rmSync(dir, { recursive: true, force: true }) })

const mocks = {
  "next/navigation": `
    let pathname
    export const setPathname = value => { pathname = value }
    export const usePathname = () => pathname
    export const useSearchParams = () => new URLSearchParams()
  `,
  "next/link": 'export default function Link(props) { return <a {...props} /> }',
  "@/lib/auth/guest-gate": "export const useGuestGate = () => ({ isGuest: false })",
  "@/lib/auth/sign-out-client": "export const signOutAndRedirect = () => {}",
  "@/lib/api/channels": "export const fetchChannels = async () => []",
  "@/lib/api/projects": "export const fetchProjects = async () => []",
  "@/components/people/PeopleSidebarSection": "export const PeopleSidebarSection = () => null",
  "@/components/layout/HeaderProfileAvatar": "export const HeaderProfileAvatar = () => null",
  "@/components/layout/GlobalSearch": "export const GlobalSearch = () => null",
  "@/hooks/useNotifications": "export const useNotifications = () => ({ unreadCount: 0 })",
}
await build({
  absWorkingDir: frontend, outfile, platform: "node", jsx: "automatic", bundle: true,
  stdin: { resolveDir: frontend, loader: "tsx", contents: `
    import { renderToStaticMarkup } from "react-dom/server"
    import { setPathname } from "next/navigation"
    import { Sidebar } from "./src/components/layout/Sidebar"
    export function render(path) {
      setPathname(path)
      return renderToStaticMarkup(<Sidebar />)
    }
  ` },
  plugins: [{ name: "sidebar-fixture", setup(b) {
    b.onResolve({ filter: /^(?:react|react-dom)(?:\/.*)?$/ }, a => ({ path: req.resolve(a.path), external: true }))
    b.onResolve({ filter: /.*/ }, a => Object.hasOwn(mocks, a.path) ? { path: a.path, namespace: "mock" } : undefined)
    b.onLoad({ filter: /.*/, namespace: "mock" }, a => ({ contents: mocks[a.path], loader: "tsx", resolveDir: frontend }))
  } }],
})
const { render } = req(outfile)

function sidebar(path: string) {
  const root = win.document.createElement("div")
  root.innerHTML = render(path)
  return root.querySelector("aside nav")!
}

test("ホームからジャーナルを開くとダッシュボードから選択が移る", () => {
  const home = sidebar("/dashboard")
  assert.equal(home.querySelector('a[href="/dashboard"]')?.textContent, "ダッシュボード")
  assert.equal(home.querySelector('a[href="/journal"]')?.textContent, "ジャーナル")
  assert.equal(home.querySelector('a[href="/journal"]')?.hasAttribute("aria-current"), false)
  const journal = sidebar("/journal")
  assert.equal(journal.querySelector('a[href="/journal"]')?.getAttribute("aria-current"), "page")
  assert.equal(journal.querySelector('a[href="/dashboard"]')?.hasAttribute("aria-current"), false)
})

test("投稿から下書き管理を開くとタイムラインから選択が移る", () => {
  const posts = sidebar("/posts")
  assert.equal(posts.querySelector('a[href="/posts/manage"]')?.textContent, "下書き管理")
  assert.equal(posts.querySelector('a[href="/posts/manage"]')?.hasAttribute("aria-current"), false)
  const drafts = sidebar("/posts/manage")
  assert.equal(drafts.querySelector('a[href="/posts/manage"]')?.getAttribute("aria-current"), "page")
  assert.equal(drafts.querySelector('a[href="/posts"]')?.hasAttribute("aria-current"), false)
})
