import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import { setPostsEnabled } from "../../../test/posts-flag.ts"
import { fileURLToPath } from "node:url"
import { build, stop } from "esbuild"
import { Window } from "happy-dom"

const frontend = fileURLToPath(new URL("../../../", import.meta.url))
const dir = mkdtempSync(join(tmpdir(), "renote-posts-visibility-"))
const outfile = join(dir, "fixture.cjs")
const req = createRequire(import.meta.url)
const win = new Window({ url: "https://example.test/me" })
after(() => {
  stop()
  win.happyDOM.close()
  rmSync(dir, { recursive: true, force: true })
})
for (const key of ["document", "navigator", "HTMLElement", "Element", "Node", "Event", "MouseEvent"])
  Object.defineProperty(globalThis, key, { value: win[key], configurable: true })
Object.assign(globalThis, { window: win, IS_REACT_ACT_ENVIRONMENT: true })

const mocks = {
  "next/navigation": `
    export const useSearchParams = () => new URLSearchParams(window.profileParams)
    export const useRouter = () => ({ push: path => window.postActions.push(["push", path]) })
  `,
  "@/components/common/ConfirmDialogProvider": "export const useConfirmDialog = () => async () => true",
  "@/components/reading/ReadingMode": "export const ReadingToc = () => null; export const useReadingChrome = () => {}",
  "@/components/ads/AdSlot": "export const AdSlot = () => null",
  "@/components/ads/PublicPostBody": "export const PublicPostBody = ({body}) => <p>{body}</p>",
  "@/components/documents/SlidePreview": "export const SlidePreview = () => null",
  "@/components/legal/PublicLegalFooter": "export const PublicLegalLinks = () => null",
  "@/lib/api/public-profile": `export const fetchPublicProfile = async () => ({
    profile: { username: "sample", display_name: "サンプル", initials: "S", social_links: {} },
    posts: window.profilePosts,
  })`,
  "@/components/people/FollowButton": "export const FollowButton = () => <button>フォロー</button>",
  "next/link": "export default function Link(props) { return <a {...props} /> }",
  "@/lib/api/me": `export const fetchMeProfile = async () => ({
    username: "sample", display_name: "サンプル", initials: "S", avatar_url: "", bio: "", pilot_statement: "",
  })`,
  "@/lib/api/focus": "export const fetchFocusState = async () => ({ summary: { heatmap: [] } })",
  "@/lib/api/journal-entries": "export const fetchJournalEntries = () => window.loadJournal()",
  "@/lib/api/documents": `
    export const fetchDocuments = params => window.loadPosts(params)
    export const deleteDocument = async id => { window.postActions.push(["delete", id]) }
  `,
  "@/lib/api/projects": "export const fetchProjects = async () => []",
  "@/lib/api/tasks": "export const fetchTasks = async () => []; export const PREVIEW_TASK_LIMIT = 5",
  "@/lib/api/client": "export const userFacingApiError = () => ''",
  "@/components/focus/FocusTimerDialog": "export const FocusTimerDialog = () => null",
  "@/components/tasks/TaskDetailClient": "export const TaskDetailClient = () => null",
  "@/components/tasks/TaskDetailDialog": "export const TaskDetailDialog = () => null",
}

await build({
  define: { "process.env.NEXT_PUBLIC_WORKERS_API_URL": JSON.stringify("https://workers.example") },
  absWorkingDir: frontend, outfile, platform: "node", jsx: "automatic", bundle: true,
  stdin: { resolveDir: frontend, loader: "tsx", contents: `
    export { act, createElement } from "react"
    export { createRoot } from "react-dom/client"
    export { PublicPostClient } from "./src/components/profile/PublicPostClient"
    export { PublicProfileClient } from "./src/components/profile/PublicProfileClient"
    export { ProjectProgressSummary } from "./src/components/projects/ProjectProgressSummary"
    export { MePageClient } from "./src/components/me/MePageClient"
    export { HomePreviewBoard } from "./src/components/dashboard/HomePreviewBoard"
  ` },
  plugins: [{ name: "posts-visibility-fixture", setup(b) {
    b.onResolve({ filter: /^(?:react|react-dom)(?:\/.*)?$/ }, a => ({ path: req.resolve(a.path), external: true }))
    b.onResolve({ filter: /.*/ }, a => Object.hasOwn(mocks, a.path) ? { path: a.path, namespace: "mock" } : undefined)
    b.onLoad({ filter: /.*/, namespace: "mock" }, a => ({ contents: mocks[a.path], loader: "tsx", resolveDir: frontend }))
  } }],
})
const { act, createElement, createRoot, MePageClient, HomePreviewBoard, PublicProfileClient, PublicPostClient, ProjectProgressSummary } = req(outfile)

async function mount(t, Component, props = {}) {
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  t.after(async () => { await act(() => root.unmount()); host.remove() })
  await act(async () => root.render(createElement(Component, props)))
  return host
}

async function clickText(host, text: string) {
  const button = Array.from(host.querySelectorAll("button")).find(b => b.textContent.trim() === text)
  assert.ok(button, text)
  await act(async () => button.click())
}

for (const enabled of [false, true]) {
  for (const fromMe of [false, true]) {
    test(`公開投稿の戻るリンクと削除後の遷移 (posts=${enabled}, fromMe=${fromMe})`, async t => {
      setPostsEnabled(t, enabled)
      win.profileParams = fromMe ? "from=me" : ""
      win.postActions = []
      t.mock.method(globalThis, "fetch", async () => Response.json({ post: {
        id: "7", title: "公開記事", body: "本文", published_at: "2026-10-01", post_format: "article",
        author: { username: "sample", display_name: "サンプル", initials: "S" },
      } }))
      const host = await mount(t, PublicPostClient, { slug: "sample" })
      const myPage = enabled ? "/me/posts" : "/me"
      const back = host.querySelector("a")
      assert.equal(back?.getAttribute("href"), fromMe ? myPage : "/u/sample")
      assert.equal(back?.textContent.trim(), fromMe
        ? (enabled ? "自分の投稿へ戻る" : "マイページへ戻る")
        : "@sample のプロフィールへ戻る")
      await clickText(host, "削除")
      assert.deepEqual(win.postActions, [["delete", "7"], ["push", fromMe ? myPage : (enabled ? "/posts" : "/")]])
    })
  }

  test(`公開投稿が404のときの戻り先 (posts=${enabled})`, async t => {
    setPostsEnabled(t, enabled)
    win.profileParams = ""
    t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 404 }))
    const host = await mount(t, PublicPostClient, { slug: "missing" })
    assert.match(host.textContent, /投稿が見つかりません/)
    const back = host.querySelector("a")
    assert.equal(back?.getAttribute("href"), enabled ? "/posts" : "/")
    assert.equal(back?.textContent.trim(), enabled ? "公開タイムラインへ戻る" : "トップへ戻る")
  })

  test(`公開プロフィールの投稿・空表示・戻り先 (${enabled})`, async t => {
    setPostsEnabled(t, enabled)
    win.profileParams = ""
    win.profilePosts = [{ id: "1", title: "試験記事", published_at: "2026-10-01", slug: "sample" }]
    const host = await mount(t, PublicProfileClient, { username: "sample" })
    assert.match(host.textContent, /サンプル/)
    assert.equal(host.textContent.includes("公開した投稿"), enabled)
    assert.equal(host.textContent.includes("試験記事"), enabled)
    assert.equal(Boolean(host.querySelector('a[href="/p/sample"]')), enabled)
    assert.equal(host.querySelector("a").getAttribute("href"), enabled ? "/posts" : "/")
    win.profileParams = "from=me"
    win.profilePosts = []
    const empty = await mount(t, PublicProfileClient, { username: "sample" })
    assert.equal(empty.textContent.includes("投稿"), enabled)
    assert.ok(empty.querySelector('a[href="/me"]'))
  })

  test(`プロジェクトの制作進行に表示する集計 (${enabled})`, async t => {
    setPostsEnabled(t, enabled)
    const host = await mount(t, ProjectProgressSummary, {
      projectId: "1", taskStatuses: [],
      production: { drafts: 2, review_waiting: 1, ready_to_publish: 4, published: 3 },
    })
    assert.match(host.textContent, /下書き2レビュー待ち1/)
    assert.equal(host.textContent.includes("公開可4"), enabled)
    assert.equal(host.textContent.includes("公開済み3"), enabled)
  })

  test(`マイページの投稿欄・集計・Activity・取得 (${enabled})`, async t => {
    setPostsEnabled(t, enabled)
    const calls = []
    const now = new Date().toISOString()
    win.loadPosts = async params => {
      calls.push(params)
      return [{ id: "sample-post", title: "サンプル投稿", publication_status: "published", published_at: now, slug: "sample-post" }]
    }
    win.loadJournal = async () => [{ id: "sample-journal", title: "週次レビュー", entry_date: now.slice(0, 10), created_at: now }]
    const host = await mount(t, MePageClient)
    assert.equal(host.textContent.includes("自分の投稿"), enabled)
    assert.equal(Boolean(host.querySelector('a[href="/me/posts"]')), enabled)
    assert.ok(host.querySelector(enabled ? ".grid-cols-3" : ".grid-cols-2"))
    assert.equal(Array.from(host.querySelectorAll("p")).some(p => p.textContent === "投稿"), enabled)
    assert.deepEqual(calls, enabled ? [{ document_kind: "post" }] : [])
    const activity = host.querySelector('button[aria-label="Activityを表示"]')
    assert.equal(activity.disabled, false)
    await act(async () => activity.click())
    assert.match(host.textContent, /週次レビューを記録しました/)
    assert.equal(host.textContent.includes("投稿を公開しました"), enabled)
  })

  test(`Activityの失敗から再試行する時もフラグに従う (${enabled})`, async t => {
    setPostsEnabled(t, enabled)
    let journalCalls = 0
    let postCalls = 0
    win.loadPosts = async () => { postCalls++; return [] }
    win.loadJournal = async () => {
      journalCalls++
      if (journalCalls === 1) throw Error("fixture journal error")
      return []
    }
    const host = await mount(t, MePageClient)
    const alert = host.querySelector('[role="alert"]')
    assert.match(alert?.textContent ?? "", /Activityを読み込めませんでした/)
    await clickText(alert, "もう一度試す")
    assert.equal(journalCalls, 2)
    assert.equal(postCalls, enabled ? 2 : 0)
    assert.equal(host.querySelector('[role="alert"]'), null)
  })

  test(`学びビューの追加・説明と投稿リンク (${enabled})`, async t => {
    setPostsEnabled(t, enabled)
    win.localStorage.clear()
    const host = await mount(t, HomePreviewBoard, { projects: [] })
    await clickText(host, "ホームを整える")
    const dialog = host.querySelector('[role="dialog"]')
    const learn = Array.from(dialog.querySelectorAll("button")).find(b => b.textContent.includes("学びを形にする"))
    assert.ok(learn)
    assert.equal(learn.textContent.includes("投稿"), enabled)
    await act(async () => learn.click())
    assert.equal(dialog.textContent.includes("投稿"), enabled)
    assert.match(dialog.textContent, enabled ? /Journalと投稿を見返します。/ : /Journalを見返します。/)
    await clickText(dialog, "+ この内容で追加")
    assert.ok(host.querySelector('a[href="/journal"]'))
    assert.equal(Boolean(host.querySelector('a[href="/posts"]')), enabled)
    assert.equal(Boolean(host.querySelector('a[href="/posts/new"]')), enabled)
    assert.equal(host.textContent.includes("投稿"), enabled)
  })
}
