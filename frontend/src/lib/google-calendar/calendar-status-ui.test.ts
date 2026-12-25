import assert from "node:assert/strict"
import { after, test } from "node:test"
import { createRequire } from "node:module"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const frontend = fileURLToPath(new URL("../../../", import.meta.url))
const req = createRequire(join(frontend, "package.json"))
const { build, stop } = req("esbuild")
const { Window } = req("happy-dom")
const dir = mkdtempSync(join(tmpdir(), "renote-google-calendar-ui-"))
await build({
  absWorkingDir: frontend,
  outfile: join(dir, "fixture.cjs"),
  platform: "node",
  format: "cjs",
  bundle: true,
  logLevel: "silent",
  stdin: {
    resolveDir: frontend,
    loader: "tsx",
    contents: `
      export { GoogleCalendarCalendarStatus } from "./src/components/calendar/GoogleCalendarCalendarStatus"
      export { GoogleCalendarPanel } from "./src/components/calendar/GoogleCalendarPanel"
      export { default as SettingsCalendarPage } from "./src/app/settings/calendar/page"
    `,
  },
  plugins: [{
    name: "fixture",
    setup(build) {
      build.onResolve({ filter: /^(react|react-dom)(\/.*)?$/ }, (args) => ({ path: req.resolve(args.path), external: true }))
      build.onResolve({ filter: /^next\/link$/ }, () => ({ path: "next/link", namespace: "mock" }))
      build.onLoad({ filter: /.*/, namespace: "mock" }, () => ({
        contents: "import React from 'react';export default function Link({children,...props}){return React.createElement('a',props,children)}",
        loader: "js",
      }))
      build.onResolve({ filter: /^@\/lib\/api\/google-calendar$/ }, () => ({ path: "google-calendar-api", namespace: "mock-api" }))
      build.onLoad({ filter: /.*/, namespace: "mock-api" }, () => ({
        contents: `
          export function fetchGoogleCalendarConnectionShared() { return globalThis.__googleCalendarApi.connection() }
          export function startGoogleCalendarOAuth() { return globalThis.__googleCalendarApi.start() }
          export function disconnectGoogleCalendar() { return globalThis.__googleCalendarApi.disconnect() }
        `,
        loader: "js",
      }))
    },
  }],
})

const win = new Window({ url: "https://app.example/calendar", width: 375 })
for (const key of ["window", "document", "navigator", "HTMLElement", "Event", "Node", "localStorage"]) {
  Object.defineProperty(globalThis, key, { configurable: true, value: key === "window" ? win : win[key] })
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const writeScope = "https://www.googleapis.com/auth/calendar.events"
const api = {
  connection: async () => ({ connected: false, google_account_email: null, token_expires_at: null, scope: null, last_sync_error: null }),
  start: async () => ({ authorization_url: "https://accounts.example/oauth", state: "state" }),
  disconnect: async () => {},
  calls: [] as string[],
}
globalThis.__googleCalendarApi = {
  connection() { api.calls.push("connection"); return api.connection() },
  start() { api.calls.push("start"); return api.start() },
  disconnect() { api.calls.push("disconnect"); return api.disconnect() },
}

const { GoogleCalendarCalendarStatus, GoogleCalendarPanel, SettingsCalendarPage } = req(join(dir, "fixture.cjs"))
const React = req("react")
const { createRoot } = req("react-dom/client")
const { createElement } = React

after(() => {
  stop()
  win.happyDOM.close()
  rmSync(dir, { recursive: true, force: true })
})

function mount(component, props = {}) {
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  return {
    container,
    async render(next = props) {
      await React.act(async () => {
        root.render(createElement(component, next))
      })
      await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    },
    async unmount() {
      await React.act(async () => root.unmount())
      container.remove()
    },
  }
}

test("the calendar screen stays quiet while the Google connection is loading or healthy", async () => {
  api.calls = []
  let release
  api.connection = () => new Promise((resolve) => { release = resolve })
  const view = mount(GoogleCalendarCalendarStatus, { notice: null })
  await view.render()
  assert.equal(view.container.textContent, "")
  await React.act(async () => {
    release({ connected: true, google_account_email: null, token_expires_at: null, scope: writeScope, last_sync_error: null })
  })
  await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  assert.equal(view.container.textContent, "")
  assert.equal(view.container.querySelector("[data-testid=google-calendar-panel]"), null)
  await view.unmount()
})

test("the calendar screen links to settings while Google Calendar is disconnected", async () => {
  api.connection = async () => ({ connected: false, google_account_email: null, token_expires_at: null, scope: null, last_sync_error: null })
  const view = mount(GoogleCalendarCalendarStatus, { notice: null })
  await view.render()
  const link = view.container.querySelector('a[href="/settings/calendar#google-calendar"]')
  assert.equal(link?.textContent, "Google カレンダーを接続 →")
  assert.doesNotMatch(view.container.textContent, /接続済み|Google と接続|Google予定を表示|接続解除/)
  await view.unmount()
})

test("the calendar screen shows a quiet notice only for reconnect and check failures", async () => {
  api.connection = async () => ({ connected: true, google_account_email: null, token_expires_at: null, scope: writeScope, last_sync_error: "refresh" })
  const sync = mount(GoogleCalendarCalendarStatus, { notice: null })
  await sync.render()
  assert.equal(sync.container.querySelector('a[href="/settings/calendar#google-calendar"]')?.textContent, "Google カレンダーの予定を取得できません。再接続してください →")
  await sync.unmount()

  api.connection = async () => ({ connected: true, google_account_email: null, token_expires_at: null, scope: "https://www.googleapis.com/auth/calendar.readonly", last_sync_error: null })
  const scope = mount(GoogleCalendarCalendarStatus, { notice: null })
  await scope.render()
  assert.equal(scope.container.querySelector('a[href="/settings/calendar#google-calendar"]')?.textContent, "Google カレンダーへの書き戻しには再接続が必要です →")
  await scope.unmount()

  let fail = true
  api.connection = async () => {
    if (fail) throw new Error("network")
    return { connected: true, google_account_email: null, token_expires_at: null, scope: writeScope, last_sync_error: null }
  }
  const failed = mount(GoogleCalendarCalendarStatus, { notice: null })
  await failed.render()
  assert.match(failed.container.textContent, /Google カレンダーの接続を確認できませんでした/)
  const retry = [...failed.container.querySelectorAll("button")].find((node) => node.textContent.includes("もう一度試す"))
  assert.ok(retry)
  fail = false
  await React.act(async () => retry.click())
  await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  assert.equal(failed.container.textContent, "")
  await failed.unmount()
})

test("an old calendar callback URL still shows the result notice", async () => {
  api.connection = async () => ({ connected: true, google_account_email: null, token_expires_at: null, scope: writeScope, last_sync_error: null })
  const view = mount(GoogleCalendarCalendarStatus, { notice: "Google カレンダーの接続をキャンセルしました。" })
  await view.render()
  assert.match(view.container.textContent, /キャンセル/)
  assert.doesNotMatch(view.container.textContent, /接続済み/)
  await view.unmount()
})

test("settings can connect, hide Google events, and disconnect", async () => {
  api.calls = []
  api.connection = async () => ({ connected: false, google_account_email: null, token_expires_at: null, scope: null, last_sync_error: null })
  const disconnected = mount(GoogleCalendarPanel)
  await disconnected.render()
  assert.match(disconnected.container.textContent, /未接続です。/)
  assert.equal([...disconnected.container.querySelectorAll("a")].some((node) => node.textContent === "日" || node.textContent === "週"), false)
  const connect = [...disconnected.container.querySelectorAll("button")].find((node) => node.textContent.includes("Google と接続"))
  assert.ok(connect)
  await disconnected.unmount()

  api.connection = async () => ({ connected: true, google_account_email: null, token_expires_at: null, scope: writeScope, last_sync_error: null })
  const connected = mount(GoogleCalendarPanel)
  await connected.render()
  assert.match(connected.container.textContent, /接続済み/)
  const visibility = connected.container.querySelector('input[type="checkbox"]')
  assert.ok(visibility)
  assert.equal(visibility.checked, true)
  await React.act(async () => { visibility.click() })
  assert.equal(window.localStorage.getItem("renote:google-calendar-visible"), "false")
  const disconnect = [...connected.container.querySelectorAll("button")].find((node) => node.textContent.includes("接続解除"))
  assert.ok(disconnect)
  await React.act(async () => disconnect.click())
  await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  assert.ok(api.calls.includes("disconnect"))
  assert.match(connected.container.textContent, /未接続です。/)
  await connected.unmount()
})

test("the settings calendar page keeps the Google Calendar section and callback notice", async () => {
  api.connection = async () => ({ connected: false, google_account_email: null, token_expires_at: null, scope: null, last_sync_error: null })
  const page = await SettingsCalendarPage({ searchParams: Promise.resolve({ google_calendar: "cancelled" }) })
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  await React.act(async () => { root.render(page) })
  await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  const view = {
    container,
    async unmount() {
      await React.act(async () => root.unmount())
      container.remove()
    },
  }
  assert.ok(view.container.querySelector("#google-calendar"))
  assert.match(view.container.textContent, /キャンセル/)
  assert.match(view.container.textContent, /Google と接続/)
  assert.equal([...view.container.querySelectorAll("a")].some((node) => node.getAttribute("href")?.includes("view=day")), false)
  await view.unmount()

  const calendarPage = readFileSync(new URL("../../app/calendar/page.tsx", import.meta.url), "utf8")
  assert.match(calendarPage, /GoogleCalendarCalendarStatus/)
  assert.doesNotMatch(calendarPage, /GoogleCalendarPanel/)
  assert.match(calendarPage, /!projectId/)
})
