import assert from "node:assert/strict"
import { after, test } from "node:test"
import { createRequire } from "node:module"
import { mkdtempSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { fileURLToPath } from "node:url"

const frontend = fileURLToPath(new URL("../../../", import.meta.url))
const req = createRequire(join(frontend, "package.json"))
const { Window } = req("happy-dom")
const { build, stop } = req("esbuild")
const dir = mkdtempSync(join(tmpdir(), "renote-owned-calendar-"))
const outfile = join(dir, "fixture.cjs")
process.env.NEXT_PUBLIC_WORKERS_API_URL = "https://api.example"
const mocks = {
  "next/link": "export default function Link({children,...props}){return <a {...props}>{children}</a>}",
  "@/lib/supabase/client": "export const createSupabaseBrowserClient=()=>({auth:globalThis.__calendarAuth})",
  "@/lib/google-calendar/visibility": "export const useGoogleCalendarVisibility=()=>globalThis.__googleVisible;export const setGoogleCalendarVisibility=()=>{}",
  "@/lib/holidays/visibility": "export const useJapaneseHolidaysVisibility=()=>false",
  "@/components/dashboard/CreateFab": "export const CreateFab=()=>null",
  "@/components/tasks/WorkViewToggle": "export const WorkViewToggle=()=>null",
  "./CalendarMemos": "export const LabelMemos=()=>null",
  "@/components/calendar/GoogleCalendarEventPanel": "export const GoogleCalendarEventPanel=()=>null",
  "@/components/calendar/SharedEventPanel": "export const SharedEventPanel=()=>null",
  "@/components/calendar/EventEditPanel": `export const dateTimeInputValue=s=>s
    export const EditEventPanel=({onSubmit,onClose})=><><button onClick={onSubmit}>保存</button><button onClick={onClose}>閉じる</button></>`,
}
await build({
  absWorkingDir: frontend, outfile, bundle: true, platform: "node", format: "cjs", logLevel: "silent",
  stdin: { resolveDir: frontend, loader: "tsx", contents: `
    export {CalendarClient} from "./src/components/calendar/CalendarClient"
    export {default as CalendarPage} from "./src/app/calendar/page"
  ` },
  plugins: [{ name: "calendar-ui", setup(b) {
    b.onResolve({ filter: /^(react|react-dom)(\/.*)?$/ }, a => ({ path: req.resolve(a.path), external: true }))
    b.onResolve({ filter: /.*/ }, a => Object.hasOwn(mocks, a.path) ? { path: a.path, namespace: "mock" } : undefined)
    b.onLoad({ filter: /.*/, namespace: "mock" }, a => ({ contents: "import React from 'react';" + mocks[a.path], loader: "tsx", resolveDir: frontend }))
  } }],
})
const win = new Window({ url: "https://app.example/calendar" })
for (const key of ["window", "document", "navigator", "HTMLElement", "Node", "Event", "localStorage"])
  Object.defineProperty(globalThis, key, { configurable: true, value: key === "window" ? win : win[key] })
globalThis.IS_REACT_ACT_ENVIRONMENT = true
win.matchMedia = query => ({ matches: query.includes("max-width"), addEventListener() {}, removeEventListener() {} })
const { CalendarClient, CalendarPage } = req(outfile)
const { act, createElement } = req("react")
const { createRoot } = req("react-dom/client")
const original = globalThis.fetch
after(() => { globalThis.fetch = original; stop(); win.happyDOM.close(); rmSync(dir, { recursive: true, force: true }) })

function calendar(title, day = "2026-12-27") {
  return Response.json({ lists: [], connections: [], events: [{ id: "12", source: "calendar", title, can_edit: true,
    participants: [], calendar_list_id: "4", description: "", start_at: day + "T11:00:00+09:00", end_at: day + "T12:00:00+09:00" }] })
}
async function fixture(t, intercept = () => {}, googleDate) {
  globalThis.__googleVisible = Boolean(googleDate)
  const state = { owner: "a", calls: [] }
  globalThis.__calendarAuth = {
    storageKey: "fixture",
    getSession: async () => ({ data: { session: { user: { id: state.owner }, access_token: state.owner } } }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
  }
  globalThis.fetch = async (input, init) => {
    const url = new URL(input)
    const token = new Headers(init.headers).get("Authorization")
    state.calls.push({ url, token, signal: init.signal })
    const result = intercept(url, init)
    if (result) return result
    if (url.pathname === "/api/v1/journal_entries") return Response.json({ journal_entry_counts: { "2026-12-27": token === "Bearer a" ? 7 : 2 } })
    return calendar(token === "Bearer a" ? "前の予定" : "新しい予定")
  }
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await act(async () => root.unmount()); container.remove() })
  const flush = () => act(async () => new Promise(resolve => setTimeout(resolve, 15)))
  const view = googleDate ? await CalendarPage({ searchParams: Promise.resolve({ date: googleDate }) })
    : createElement(CalendarClient, { initialDate: "2026-12-27" })
  await act(async () => root.render(view))
  await flush()
  async function click(label) {
    const button = [...container.querySelectorAll("button")].find(b => b.getAttribute("aria-label") === label || b.textContent.includes(label))
    assert.ok(button, label)
    await act(async () => button.click())
    await flush()
  }
  return { state, container, click, flush }
}

test("a cross-tab account switch inside the session cache window replaces both events and counts", async t => {
  const { state, container, flush } = await fixture(t)
  assert.match(container.textContent, /前の予定/)
  assert.match(container.textContent, /7件/)
  state.owner = "b"
  await act(async () => win.dispatchEvent(new win.StorageEvent("storage", { key: "fixture" })))
  await flush()
  assert.match(container.textContent, /2件/)
  assert.match(container.textContent, /新しい予定/)
  assert.doesNotMatch(container.textContent, /前の予定|7件/)
  for (const path of ["/api/v1/calendar", "/api/v1/journal_entries"])
    assert.deepEqual(state.calls.filter(c => c.url.pathname === path).map(c => c.token), ["Bearer a", "Bearer b"])
})

test("a changed session invalidates both delayed responses before a storage event arrives", async t => {
  const events = Promise.withResolvers()
  const counts = Promise.withResolvers()
  let waiting = true
  const { state, container, flush } = await fixture(t, url => {
    if (waiting) return url.pathname.endsWith("journal_entries") ? counts.promise : events.promise
  })
  waiting = false
  state.owner = "b"
  await act(async () => {
    events.resolve(calendar("前の予定"))
    counts.resolve(Response.json({ journal_entry_counts: { "2026-12-27": 7 } }))
  })
  await flush()
  assert.doesNotMatch(container.textContent, /前の予定|7件/)
  assert.match(container.textContent, /新しい予定/)
  assert.match(container.textContent, /2件/)
})

test("finishing a December edit during a March read refreshes only March", async t => {
  const pending = Promise.withResolvers()
  const save = Promise.withResolvers()
  let waitForMarch = false
  const { state, container, click, flush } = await fixture(t, (url, init) => {
    if (init.method === "PATCH") return save.promise
    if (url.pathname !== "/api/v1/calendar" || !waitForMarch) return
    return pending.promise.then(response => response.clone())
  })
  await click("前の予定")
  await click("保存")
  await click("閉じる")
  await click("月表示")
  await click("次の月")
  await click("次の月")
  waitForMarch = true
  await click("次の月")
  const calls = () => state.calls.filter(c => c.url.pathname === "/api/v1/calendar")
  const march = calls().at(-1).url.href
  const beforeSave = calls().length
  assert.equal(new Date(calls().at(-1).url.searchParams.get("start_at")).getMonth(), 1)
  await act(async () => save.resolve(Response.json({ event: { id: "12" } })))
  await flush()
  assert.deepEqual(calls().slice(beforeSave).map(c => c.url.href), [march])
  await act(async () => pending.resolve(calendar("移動先の予定", "2027-03-27")))
  await click("週表示")
  assert.match(container.textContent, /移動先の予定/)
})

for (const date of ["2026-12-15", "2026-12-27"]) {
  test(`Google connection is shared within an owner only, including mobile range changes on ${date}`, async t => {
    const first = Promise.withResolvers()
    const second = Promise.withResolvers()
    const path = "/api/v1/integrations/google_calendar/connection"
    const { state, container, flush } = await fixture(t, (url, init) => {
      if (url.pathname !== path) return
      const account = new Headers(init.headers).get("Authorization")
      return (account === "Bearer a" ? first : second).promise.then(connection =>
        Response.json({ google_calendar_connection: connection }))
    }, date)
    t.after(() => {
      first.resolve({ connected: false })
      second.resolve({ connected: false })
    })
    const connections = () => state.calls.filter(c => c.url.pathname === path).map(c => c.token)
    const initial = connections()
    state.owner = "b"
    await act(async () => win.dispatchEvent(new win.StorageEvent("storage", { key: "fixture" })))
    await flush()
    await act(async () => second.resolve({ connected: false }))
    await act(async () => first.resolve({ connected: true, scope: "" }))
    await flush()
    assert.deepEqual(initial, ["Bearer a"])
    assert.deepEqual(connections(), ["Bearer a", "Bearer b"])
    assert.ok(!state.calls.some(c => c.url.pathname.endsWith("google_calendar/events")))
    assert.doesNotMatch(container.textContent, /再接続が必要/)
    await act(async () => win.dispatchEvent(new Event("renote-google-calendar-changed")))
    await flush()
    assert.deepEqual(connections(), ["Bearer a", "Bearer b", "Bearer b"])
  })
}
