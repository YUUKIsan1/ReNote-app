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
import { isPublicReaderPath } from "../auth/redirects.ts"
import { isShelllessPath } from "../app-shell-paths.ts"
import { isAppSurfacePath } from "../pwa/update-prompt-gate.ts"
import { normalizeRoutePath, redactText } from "../observability/sentry-scrub.ts"

const slug = "a".repeat(24)
const path = `/t/${slug}`
const frontend = fileURLToPath(new URL("../../../", import.meta.url))
const dir = mkdtempSync(join(tmpdir(), "renote-templates-"))
const outfile = join(dir, "fixture.cjs")
const win = new Window({ url: "https://example.test" + path })
after(() => {
  stop()
  win.happyDOM.close()
  rmSync(dir, { recursive: true, force: true })
})
for (const key of ["document", "navigator", "HTMLElement", "Element", "Node", "Event", "MouseEvent"])
  Object.defineProperty(globalThis, key, { value: win[key], configurable: true })
Object.assign(globalThis, { window: win, IS_REACT_ACT_ENVIRONMENT: true })

const req = createRequire(import.meta.url)
const mocks = {
  "next/link": "export default function Link({prefetch, ...props}) { return <a {...props} /> }",
  "@/lib/auth/guest-gate": "export const useGuestGate = () => ({ sessionUserId: window.owner })",
  "@/lib/api/me": "export const fetchMeProfile = async () => ({id: 'db-id'})",
  "@/components/settings/QuickMemoShortcutSettings": "export const QuickMemoShortcutSettings = () => null",
  "@/components/settings/AccountWithdrawalSection": "export const AccountWithdrawalSection = () => null",
  "@/components/auth/UpdatePasswordForm": "export const UpdatePasswordForm = () => null",
  "next/navigation": "export const useRouter = () => ({ replace: url => window.destination = url })",
  "@/lib/supabase/client": `export const createSupabaseBrowserClient = () => ({ auth: {
    onAuthStateChange(callback) {
      window.login = () => callback("SIGNED_IN", { user: { id: "reader" } })
      callback("INITIAL_SESSION", null)
      return { data: { subscription: { unsubscribe() {} } } }
    }
  } })`,
  "@/lib/api/client": `export class ApiException extends Error {}
    export const apiFetchForOwner = (...args) => window.ownerRequest(...args)
    export const readFreshBrowserSessionUserId = async () => window.owner
    export const apiFetch = (...args) => window.api(...args)`,
}
await build({
  absWorkingDir: frontend, outfile, platform: "node", jsx: "automatic", bundle: true,
  stdin: { resolveDir: frontend, loader: "tsx", contents: `
    export { act, createElement } from "react"
    export { createRoot } from "react-dom/client"
    export { TemplateGallery } from "./src/components/templates/TemplateGallery"
    export { TemplateEditor } from "./src/components/templates/TemplateEditor"
    export { PublicTemplatePage } from "./src/components/templates/PublicTemplatePage"
    export { AccountSettingsPanel } from "./src/components/settings/AccountSettingsPanel"
  ` },
  plugins: [{ name: "template-fixture", setup(b) {
    b.onResolve({ filter: /^(?:react|react-dom)(?:\/.*)?$/ }, a => ({ path: req.resolve(a.path), external: true }))
    b.onResolve({ filter: /.*/ }, a => Object.hasOwn(mocks, a.path) ? { path: a.path, namespace: "mock" } : undefined)
    b.onLoad({ filter: /.*/, namespace: "mock" }, a => ({ contents: mocks[a.path], loader: "tsx", resolveDir: frontend }))
  } }],
})
const { act, createElement, createRoot, TemplateGallery, TemplateEditor, PublicTemplatePage, AccountSettingsPanel } = req(outfile)
const template = {
  title: "公開パック", description: "紹介文", tags: ["動画"], author: { display_name: "作成者", username: "author" },
  clone_count: 3, snapshot: {
    tasks: [{ title: "準備", description: "手順" }],
    documents: [{ title: "台本", body: "**本文** <script>alert(0)</script>", document_type: "draft" }],
    ai_prompts: [{ title: "質問", prompt: "構成を考える" }],
  },
}

test("the share link is public, shellless, free of update prompts and redacted in diagnostics", () => {
  assert.ok(isPublicReaderPath(path))
  assert.ok(isShelllessPath(path))
  assert.equal(isAppSurfacePath(path), false)
  assert.equal(normalizeRoutePath(path), "/t/[slug]")
  assert.equal(normalizeRoutePath("/api/v1/public/templates/" + slug + "/clone"), "/api/v1/public/templates/[slug]/clone")
  assert.ok(!redactText(encodeURIComponent(path)).includes(slug))
})

test("guests return to the same preview and signing in never clones without a tap", async () => {
  const root = createRoot(document.body)
  const copies = []
  win.ownerRequest = async (...args) => { copies.push(args); return { project_id: "99" } }
  await act(async () => root.render(createElement(PublicTemplatePage, { template, slug, returning: true })))
  const link = document.querySelector("footer a")
  assert.equal(new URL(link.href).searchParams.get("next"), path + "?auto_clone=1")
  for (const text of ["公開パック","紹介文","#動画","作成者","@author","3 回複製","準備","手順","台本","構成を考える"])
    assert.ok(document.body.textContent.includes(text), text)
  assert.equal(document.querySelector("strong")?.textContent,"本文")
  assert.equal(document.querySelector("script"),null)
  await act(async () => win.login())
  assert.equal(copies.length,0)
  const button = document.querySelector("footer button")
  await act(async () => { button.click(); button.click() })
  assert.equal(copies.length,1)
  assert.ok(copies[0][2].headers["Idempotency-Key"])
  assert.equal(win.destination,"/projects/99")
  await act(async () => root.unmount())
})

for (const enabled of [false, true]) test(`owner selection excludes protected documents, sheets and posts and requires confirmation (posts: ${enabled})`, async t => {
  setPostsEnabled(t, enabled)
  const root = createRoot(document.body)
  const writes = []
  win.api = async (url, init) => {
    if (init.method === "POST") return { ...template, version:"preview" }
    if (init.method === "PUT") {
      writes.push(JSON.parse(init.body))
      return { ...template, is_published: true, public_slug: slug }
    }
    return {
      template: null, tasks: [{id:"11",title:"準備"}],
      documents: [
        { id: "1", title: "保護した資料", document_kind: "knowledge", eligible: false, ineligible_reason: "protected" },
        { id: "2", title: "シート", document_kind: "knowledge", eligible: false, ineligible_reason: "sheet" },
        { id: "3", title: "通常の投稿", document_kind: "post", eligible: false, ineligible_reason: "post" },
        { id: "4", title: "保護した投稿下書き", document_kind: "post", eligible: false, ineligible_reason: "protected" },
      ],
    }
  }
  await act(async () => root.render(createElement(TemplateEditor, { projectId:"42", name:"公開パック", close() {} })))
  assert.match(document.body.textContent, /保護した資料/)
  assert.equal(document.body.textContent.includes("保護した投稿下書き"), enabled)
  assert.equal(document.body.textContent.includes("通常の投稿"), enabled)
  assert.equal(document.querySelectorAll("input:disabled").length, enabled ? 4 : 2)
  assert.equal(document.body.textContent.includes("Post は含められません"), enabled)
  for (const reason of ["暗号化保護中のため含められません","シート形式は含められません"])
    assert.ok(document.body.textContent.includes(reason))
  await act(async () => document.querySelector(".action-primary").click())
  const publish = document.querySelector(".action-primary")
  assert.ok(publish.disabled)
  assert.equal(writes.length,0)
  await act(async () => document.querySelector("input[type=checkbox]").click())
  await act(async () => publish.click())
  assert.deepEqual(writes[0].task_ids,["11"])
  assert.deepEqual(writes[0].document_ids,[])
  assert.equal(writes[0].version,"preview")
  assert.equal(writes[0].is_listed,false)
  assert.ok(!("snapshot" in writes[0]))
  assert.ok(document.body.textContent.includes(path))
  await act(async () => root.unmount())
})

test("existing projects can still stop sharing and delete a template by project ID", async () => {
  const root = createRoot(document.body)
  const calls = []
  const saved = { ...template, public_slug: slug, is_published: true }
  win.api = async (url, init) => {
    calls.push([url, init.method ?? "GET", init.body && JSON.parse(init.body)])
    if (init.method === "PATCH") return { ...saved, is_published: false }
    if (init.method === "DELETE") return { deleted: true }
    return { template: saved, tasks: [], documents: [] }
  }
  const click = async label => {
    const button = [...document.querySelectorAll("button")].find(el => el.textContent === label)
    assert.ok(button, label)
    await act(async () => button.click())
  }
  await act(async () => root.render(createElement(TemplateEditor, { projectId: "42", name: "動画", close() {} })))
  assert.doesNotMatch(document.body.textContent, /この画面からは公開を再開できません/)
  await click("公開を停止")
  assert.ok([...document.querySelectorAll("button")].some(el => el.textContent === "公開を再開"))
  await click("テンプレートを削除")
  assert.equal(calls.length, 2)
  await click("削除する")
  assert.deepEqual(calls, [
    ["/api/v1/projects/42/template", "GET", undefined],
    ["/api/v1/projects/42/template", "PATCH", { is_published: false }],
    ["/api/v1/projects/42/template", "DELETE", undefined],
  ])
  assert.ok(!document.body.textContent.includes(path))
  await act(async () => root.unmount())
})

const detached = { title: "公開中の手順", public_slug: slug, is_published: true, is_listed: false, clone_count: 2 }
const collection = "/api/v1/project-templates"

function settings(t, request) {
  const root = createRoot(document.body)
  win.ownerRequest = request
  t.after(async () => { await act(() => root.unmount()) })
  return async owner => {
    win.owner = owner
    await act(async () => root.render(createElement(AccountSettingsPanel)))
  }
}

test("account settings retry, stop sharing and confirm deletion without requiring a project", async t => {
  const calls = []
  const render = settings(t, async (url, owner, init) => {
    calls.push([url, owner, init.method ?? "GET", init.body && JSON.parse(init.body)])
    if (calls.length === 1) throw Error("private failure")
    if (init.method === "PATCH") return { ...detached, is_published: false }
    if (init.method === "DELETE") return { deleted: true }
    return [detached, { ...detached, title: "別の手順", public_slug: "b".repeat(24), is_published: false }]
  })
  const click = async label => {
    const button = [...document.querySelectorAll("button")].find(el => el.textContent === label)
    assert.ok(button, label)
    await act(async () => button.click())
  }
  await render("user-a")
  assert.match(document.querySelector('[role="alert"]')?.textContent ?? "", /テンプレート/)
  assert.doesNotMatch(document.body.textContent, /private failure/)
  await click("もう一度試す")
  assert.match(document.body.textContent, /公開中の手順/)
  assert.equal(document.querySelector('[role="alert"]'), null)
  const stop = [...document.querySelectorAll("button")].find(el => el.textContent === "公開を停止")
  const notice = "停止すると、この画面からは公開を再開できません。"
  const hints = [...document.querySelectorAll("p")].filter(el => el.textContent === notice)
  assert.equal(hints.length, 1)
  assert.equal(document.getElementById(stop.getAttribute("aria-describedby")), hints[0])
  assert.ok(stop.closest("section").textContent.includes(notice))
  assert.match(stop.closest("section").textContent, /リンク限定/)
  assert.doesNotMatch(document.body.textContent, /全体公開中/)
  assert.ok(![...document.querySelectorAll("button")].some(el => el.textContent === "リンク限定に戻す" || el.textContent === "公開を再開"))
  await click("公開を停止")
  assert.equal([...document.querySelectorAll("span")].filter(el => el.textContent === "停止中").length, 2)
  assert.doesNotMatch(document.body.textContent, /公開を停止|公開を再開|リンクをコピー/)
  await click("テンプレートを削除")
  await click("キャンセル")
  await click("テンプレートを削除")
  assert.equal(calls.length, 3)
  await click("削除する")
  assert.doesNotMatch(document.body.textContent, /公開中の手順/)
  assert.match(document.body.textContent, /別の手順/)
  assert.deepEqual(calls, [
    [collection, "user-a", "GET", undefined],
    [collection, "user-a", "GET", undefined],
    [collection + "/" + slug, "user-a", "PATCH", { is_published: false }],
    [collection + "/" + slug, "user-a", "DELETE", undefined],
  ])
  await click("テンプレートを削除")
  await click("削除する")
  assert.deepEqual(calls.at(-1), [collection + "/" + "b".repeat(24), "user-a", "DELETE", undefined])
  assert.doesNotMatch(document.body.textContent, /テンプレート|別の手順/)
})

test("account settings hide empty results and discard the previous owner's late response", async t => {
  const owners = []
  let finish
  const pending = new Promise(resolve => { finish = resolve })
  const render = settings(t, async (_url, owner) => {
    owners.push(owner)
    return owner === "user-a" ? pending : []
  })
  await render(null)
  assert.deepEqual(owners, [])
  await render("user-a")
  await render("user-b")
  await act(async () => finish([detached]))
  assert.deepEqual(owners, ["user-a", "user-b"])
  assert.doesNotMatch(document.body.textContent, /テンプレート|公開中の手順/)
  assert.ok(!document.body.textContent.includes(slug))
})

test("republication restores only previously selected candidates in saved document order", async () => {
  const root = createRoot(document.body)
  const previews = []
  win.api = async (_url, init) => {
    if (init.method === "POST") {
      previews.push(JSON.parse(init.body))
      return { ...template, version: "current" }
    }
    return {
      template: {
        ...template, public_slug: slug, is_published: true,
        snapshot: { ...template.snapshot, documents: [template.snapshot.documents[0], template.snapshot.documents[0]] },
      },
      tasks: [
        { id: "1", title: "準備", selected: false },
        { id: "2", title: "改名済み", selected: true },
        { id: "3", title: "新規", selected: false },
      ],
      documents: [
        { id: "4", title: "台本", eligible: true, selected_position: null },
        { id: "5", title: "台本", eligible: true, selected_position: 1 },
        { id: "6", title: "改名済み", eligible: true, selected_position: 0 },
        { id: "7", title: "保護中", eligible: false, ineligible_reason: "protected", selected_position: null },
      ],
    }
  }
  await act(async () => root.render(createElement(TemplateEditor, { projectId: "42", name: "動画", close() {} })))
  await act(async () => document.querySelector(".action-primary").click())
  assert.equal(document.querySelector('input[value="link"]').checked, true)
  const checked = Array.from(document.querySelectorAll("fieldset input[type=checkbox]"), el => el.checked)
  assert.deepEqual(checked, [false, true, false, false, true, true, false])
  await act(async () => document.querySelector(".action-primary").click())
  assert.deepEqual(previews[0].task_ids, ["2"])
  assert.deepEqual(previews[0].document_ids, ["6", "5"])
  assert.ok(document.querySelector(".action-primary").disabled)
  await act(async () => root.unmount())
})

test("older or removed selections require manual review and never fall back to selecting all", async () => {
  const root = createRoot(document.body)
  win.api = async () => ({
    template: { ...template, public_slug: slug, is_published: false },
    tasks: [{ id: "1", title: "準備" }], documents: [],
  })
  await act(async () => root.render(createElement(TemplateEditor, { projectId: "42", name: "動画", close() {} })))
  await act(async () => document.querySelector(".action-primary").click())
  assert.equal(document.querySelector("input[type=checkbox]").checked, false)
  assert.match(document.body.textContent, /前回の選択を一部復元できませんでした/)
  await act(async () => root.unmount())
})

test("全体公開は明示選択と確認を必要とし、同じリンクのまま掲載を解除できる", async t => {
  const root = createRoot(document.body)
  t.after(async () => { await act(async () => root.unmount()) })
  const actions = []
  win.api = async (_, init) => {
    if (!init.method) return { template: null, tasks: [{id:"1",title:"準備"}], documents: [] }
    const body = JSON.parse(init.body)
    actions.push([init.method, body])
    if (init.method === "POST") return { ...template, is_listed: body.is_listed, version: "listed-preview" }
    return { ...template, public_slug: slug, is_published: true, is_listed: body.is_listed }
  }
  await act(async () => root.render(createElement(TemplateEditor, { projectId:"42", name:"公開パック", close() {} })))
  assert.equal(document.querySelector('input[value="link"]').checked, true)
  await act(async () => document.querySelector('input[value="gallery"]').click())
  await act(async () => document.querySelector(".action-primary").click())
  assert.equal(actions[0][1].is_listed, true)
  assert.match(document.body.textContent, /ギャラリー/)
  assert.equal(document.querySelector(".action-primary").disabled, true)
  await act(async () => document.querySelector("input[type=checkbox]").click())
  await act(async () => document.querySelector(".action-primary").click())
  assert.equal(actions[1][1].is_listed, true)
  assert.equal(actions[1][1].version, "listed-preview")
  assert.match(document.body.textContent, /全体公開中/)
  assert.doesNotMatch(document.body.textContent, /この画面からは公開を再開できません/)
  const unlist = Array.from(document.querySelectorAll("button")).find(b => b.textContent.includes("リンク限定に戻す"))
  assert.ok(unlist)
  await act(async () => unlist.click())
  assert.deepEqual(actions[2], ["PATCH", { is_listed: false }])
  assert.ok(document.body.textContent.includes(path))
  assert.equal(document.body.textContent.includes("リンク限定に戻す"), false)
})

test("ギャラリーは取得失敗から再試行し、人気順や追加読み込みと空の検索結果を扱う", async t => {
  const root = createRoot(document.body)
  t.after(async () => { await act(async () => root.unmount()) })
  const requests = []
  const next = "b".repeat(24)
  win.api = async (path, init) => {
    const url = new URL(path, win.location.origin)
    requests.push([url.pathname, url.searchParams, init.cache])
    if (requests.length === 1) throw Error("offline")
    if (url.searchParams.get("q")) return { templates: [], next_cursor: null }
    const more = url.searchParams.has("cursor")
    return { templates: [{ ...template, title: more ? "次の作品" : "最初の作品", public_slug: more ? next : slug }],
      next_cursor: more ? null : slug }
  }
  const click = async label => {
    const button = Array.from(document.querySelectorAll("button")).find(b => b.textContent.includes(label))
    assert.ok(button, label)
    await act(async () => button.click())
  }
  await act(async () => root.render(createElement(TemplateGallery)))
  assert.ok(document.querySelector('[role="alert"]'))
  await click("再試行")
  assert.equal(requests[1][0], "/api/v1/template-gallery")
  assert.equal(requests[1][2], "no-store")
  assert.equal(requests[1][1].get("sort"), "newest")
  assert.ok(document.querySelector('a[href="/t/' + slug + '?from=gallery"]'))
  await click("もっと見る")
  assert.equal(requests.at(-1)[1].get("cursor"), slug)
  assert.match(document.body.textContent, /最初の作品.*次の作品/)
  await click("人気順")
  assert.equal(requests.at(-1)[1].get("sort"), "popular")
  assert.equal(requests.at(-1)[1].has("cursor"), false)
  assert.doesNotMatch(document.body.textContent, /次の作品/)
  const search = document.querySelector('input[type="search"]')
  await act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value").set.call(search,"資料")
    search.dispatchEvent(new win.Event("input",{ bubbles: true }))
  })
  await act(async () => new Promise(resolve => setTimeout(resolve, 340)))
  assert.equal(requests.at(-1)[1].get("q"), "資料")
  assert.match(document.body.textContent, /見つかりません/)
})
