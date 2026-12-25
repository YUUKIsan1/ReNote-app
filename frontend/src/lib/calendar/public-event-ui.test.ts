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
const dir = mkdtempSync(join(tmpdir(), "event-ui-"))
const outfile = join(dir, "fixture.cjs")
const win = new Window({ url: "https://app.example/calendar", width: 375 })
for (const name of ["window", "document", "navigator", "HTMLElement", "Event", "Node"]) {
  Object.defineProperty(globalThis, name, { configurable: true, value: name === "window" ? win : win[name] })
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true
after(() => {
  stop()
  rmSync(dir, { recursive: true, force: true })
  return win.happyDOM.close()
})

const mocks = {
  "next/link": 'import React from "react"; export default props => React.createElement("a", props)',
  "next/navigation": 'export function notFound() { throw new Error("HTTP 404") }',
  "next/server": "export const NextResponse = { next: () => ({}) }",
  "@/lib/supabase/proxy": 'export function updateSession() { throw Error("Unexpected session lookup") }',
  "@/lib/supabase/client": `
    export function createSupabaseBrowserClient() {
      return { auth: { onAuthStateChange(callback) {
        const id = globalThis.__eventViewer
        callback("INITIAL_SESSION", id ? { user: { id } } : null)
        return { data: { subscription: { unsubscribe() {} } } }
      } } }
    }`,
  "@/lib/api/client": `
    export class ApiException extends Error { constructor(status) { super(); this.status = status } }
    export const apiFetch = (...args) => globalThis.__eventRequest(...args)
    export const apiFetchForOwner = (path, owner, init) => apiFetch(path, init, owner)`,
}
await build({
  absWorkingDir: frontend, outfile, bundle: true, platform: "node", format: "cjs", jsx: "automatic",
  define: { "process.env.NEXT_PUBLIC_WORKERS_API_URL": '"https://api.example"' },
  stdin: {
    contents: `
      export { act, createElement } from "react"
      export { createRoot } from "react-dom/client"
      export { ApiException } from "@/lib/api/client"
      export { proxy } from "./src/proxy"
      export { default as EventPage } from "./src/app/e/[slug]/page"
      export { default as EventNotFound } from "./src/app/e/[slug]/not-found"
      export { PublicEventPage } from "./src/components/calendar/PublicEventPage"
      export { EventRegistrationSettings } from "./src/components/calendar/EventRegistrationSettings"
    `,
    resolveDir: frontend,
  },
  plugins: [{
    name: "event-browser",
    setup(bundle) {
      bundle.onResolve({ filter: /^(?:react|react-dom)(?:\/.*)?$/ }, ({ path }) =>
        ({ path: requireFrontend.resolve(path), external: true }))
      bundle.onResolve({ filter: /^(?:next\/|@\/lib\/)/ }, ({ path }) =>
        Object.hasOwn(mocks, path) ? { path, namespace: "mock" } : undefined)
      bundle.onLoad({ filter: /.*/, namespace: "mock" }, ({ path }) => ({ contents: mocks[path], resolveDir: frontend }))
    },
  }],
})
const { act, createElement, createRoot, EventPage, EventNotFound, PublicEventPage, EventRegistrationSettings, ApiException, proxy } = requireFrontend(outfile)
const slug = "ExampleEventToken1234567"
const event = {
  title: "読書会", description: "本の紹介", location: "図書室", remaining: 1,
  start_at: "2099-01-01T00:00:00Z", end_at: "2099-01-01T01:00:00Z",
  host: { username: "sample_host", display_name: "主催者", avatar_url: "" },
}
const seat = { organizer: false, registered: false, online_url: null, remaining: 1 }
const meeting = "https://example.invalid/meeting"
const explanation = "リンクが間違っているか、公開が停止されています。"

async function mount(t: TestContext, replies: unknown[], { viewer = "reader", settings = false, props = { event, slug }, content = null } = {}) {
  const calls: { path: string; method: string; body?: object; owner?: string }[] = []
  globalThis.__eventViewer = viewer
  globalThis.__eventRequest = async (path, init, owner) => {
    calls.push({ path, method: init.method ?? "GET", body: init.body && JSON.parse(init.body), owner })
    const result = replies.shift()
    if (result instanceof Error) throw result
    return result
  }
  const el = document.createElement("div")
  document.body.append(el)
  const root = createRoot(el)
  t.after(async () => {
    await act(async () => root.unmount())
    el.remove()
    delete globalThis.__eventRequest
    delete globalThis.__eventViewer
  })
  await act(async () => root.render(content ?? (settings
    ? createElement(EventRegistrationSettings, { id: "12" })
    : createElement(PublicEventPage, props))))
  function button(text: string) {
    const found = Array.from(el.querySelectorAll("button")).find(b => b.textContent === text)
    assert.ok(found, text)
    return found
  }
  const click = (text: string) => act(async () => button(text).click())
  return { el, calls, button, click }
}

for (const status of [200, 404]) {
  test(`public route handles HTTP ${status} from one anonymous request`, async t => {
    const read = t.mock.method(globalThis, "fetch", async () => Response.json(status === 200 ? event : {}, { status }))
    await proxy({ nextUrl: { pathname: "/e/" + slug }, headers: new Headers() })
    const page = EventPage({ params: Promise.resolve({ slug }) })
    let content
    if (status === 404) {
      await assert.rejects(page, /HTTP 404/)
      content = createElement(EventNotFound)
    } else {
      content = await page
    }
    assert.equal(read.mock.callCount(), 1)
    const [url, init] = read.mock.calls[0].arguments
    assert.equal(url, "https://api.example/api/v1/events/" + slug)
    assert.equal(init.headers, undefined)
    assert.equal(init.cache, "no-store")
    const { el, calls } = await mount(t, [], { viewer: "", content })
    assert.equal(calls.length, 0)
    if (status === 404) {
      assert.equal(el.querySelector("h1")?.textContent, "イベントが見つかりません")
      assert.ok(el.textContent.includes(explanation))
    } else {
      assert.equal(el.querySelector("h1")?.textContent, event.title)
      const login = el.querySelector('a[href^="/login"]')!
      assert.equal(login.textContent, "ログインして申し込む")
      assert.equal(new URL(login.href).searchParams.get("next"), "/e/" + slug)
    }
  })
}

test("registration shows private and calendar links until cancellation restores the seat", async t => {
  const { el, click, calls } = await mount(t, [seat, { ...seat, remaining: 0, registered: true, online_url: meeting }, seat])
  assert.ok(!el.innerHTML.includes(meeting))
  await click("申し込む")
  assert.match(el.textContent, /申し込み済み/)
  assert.ok(el.querySelector('a[href^="https://calendar.google.com/"]'))
  assert.match(el.textContent, /\.ics をダウンロード/)
  assert.ok(el.innerHTML.includes(meeting))
  await click("申し込みをキャンセル")
  assert.match(el.textContent, /残り 1 席/)
  assert.doesNotMatch(el.textContent, /申し込み済み|カレンダーに追加/)
  assert.ok(!el.innerHTML.includes(meeting))
  assert.deepEqual(calls.map(c => c.method), ["GET", "POST", "DELETE"])
  assert.ok(calls.every(c => c.path === "/api/v1/events/" + slug + "/registrations" && c.owner === "reader"))
})

test("a full event cannot accept another registration", async t => {
  const { button } = await mount(t, [{ ...seat, remaining: 0 }])
  assert.ok(button("満席").disabled)
})

test("an ended event cannot accept registrations", async t => {
  const past = { ...event, start_at: "2000-01-01T00:00:00Z", end_at: "2000-01-01T01:00:00Z" }
  const { button } = await mount(t, [seat], { props: { slug, event: past } })
  assert.ok(button("イベントは終了しました").disabled)
})

test("the organizer sees the meeting link and no signup action", async t => {
  const { el } = await mount(t, [{ ...seat, organizer: true, online_url: meeting }])
  assert.match(el.textContent, /あなたが主催するイベントです/)
  assert.ok(el.innerHTML.includes(meeting))
  assert.equal(el.querySelector("footer button"), null)
})

test("retrying a failed seat lookup works and a stopped event explains the 404", async t => {
  const { el, click, calls } = await mount(t, [new Error(), seat, new ApiException(404)])
  assert.match(el.textContent, /申し込み状況を取得できませんでした/)
  await click("もう一度試す")
  await click("申し込む")
  assert.deepEqual(calls.map(c => c.method), ["GET", "GET", "POST"])
  assert.equal(el.querySelector("h1")?.textContent, "イベントが見つかりません")
  assert.ok(el.textContent.includes(explanation))
  assert.doesNotMatch(el.textContent, /読書会|申し込む/)
})

test("organizer retries settings, publishes, copies, checks attendees and stops", async t => {
  const draft = { registration_enabled: false, capacity: 2, location: "図書室", online_url: meeting }
  const saved = { ...draft, registration_enabled: true, public_slug: slug, attendees: [] }
  const attendees = [{ display_name: "参加者", username: "sample_reader", registered_at: event.start_at }]
  const { el, calls, click } = await mount(t, [
    new Error(), { ...draft, public_slug: null, attendees: [] }, saved,
    { ...saved, attendees }, { ...saved, attendees, registration_enabled: false },
  ], { settings: true })
  assert.match(el.textContent, /公開設定を取得できませんでした/)
  await click("もう一度試す")
  const toggle = () => act(async () => el.querySelector('input[type="checkbox"]')!.click())
  await toggle()
  await click("保存して公開する")
  assert.deepEqual(calls[2].body, { ...draft, registration_enabled: true })
  const copy = t.mock.method(navigator.clipboard, "writeText", async () => {})
  await click("公開URLをコピー")
  assert.equal(copy.mock.calls[0].arguments[0], "https://app.example/e/" + slug)
  await click("更新")
  assert.match(el.textContent, /参加者 1\/2人/)
  assert.equal(el.querySelector('a[href="/u/sample_reader"]')?.textContent, "参加者 @sample_reader")
  assert.equal(el.querySelector("time")?.dateTime, event.start_at)
  await toggle()
  await click("公開を停止する")
  assert.deepEqual(calls[4].body, draft)
  assert.ok(calls.every(c => c.path === "/api/v1/calendar/events/12/registration"))
  assert.deepEqual(calls.map(c => c.method), ["GET", "GET", "PATCH", "GET", "PATCH"])
  assert.doesNotMatch(el.textContent, /公開URLをコピー/)
  assert.match(el.textContent, /公開と申し込みを停止しました/)
})
