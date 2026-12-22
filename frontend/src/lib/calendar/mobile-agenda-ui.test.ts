import assert from "node:assert/strict"
import { after, test } from "node:test"
import { createRequire } from "node:module"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { dayKey } from "./dates.ts"
import {
  googleCalendarMobileVisibleRange,
  googleCalendarRangeForViewport,
  googleCalendarMonthRange,
  googleCalendarVisibleRange,
  googleCalendarWeekRange,
} from "../google-calendar/range.ts"

const frontend = fileURLToPath(new URL("../../../", import.meta.url))
const req = createRequire(join(frontend, "package.json"))
const { build, stop } = req("esbuild")
const { Window } = req("happy-dom")
const dir = mkdtempSync(join(tmpdir(), "renote-mobile-calendar-"))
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
    contents: "export { MobileCalendarAgenda, MobileCalendarSection } from './src/components/calendar/MobileCalendarAgenda'",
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
      build.onResolve({ filter: /^@\/lib\/api\/(journal-entries|documents)$/ }, (args) => ({ path: args.path, namespace: "mock-api" }))
      build.onLoad({ filter: /journal-entries$/, namespace: "mock-api" }, () => ({
        contents: `
          export function fetchJournalEntries(params) { return globalThis.__mobileCalendarApi.entries(params) }
          export function fetchJournalEntryDates(params) { return globalThis.__mobileCalendarApi.dates(params) }
        `,
        loader: "js",
      }))
      build.onLoad({ filter: /documents$/, namespace: "mock-api" }, () => ({
        contents: "export function fetchDocuments(params) { return globalThis.__mobileCalendarApi.documents(params) }",
        loader: "js",
      }))
    },
  }],
})
const win = new Window({ url: "https://app.example/calendar" })
for (const key of ["window", "document", "navigator", "HTMLElement", "Event", "Node"]) {
  Object.defineProperty(globalThis, key, { configurable: true, value: key === "window" ? win : win[key] })
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true
// Viewport: mobile unless a test says otherwise.
let mobileMatches = true
win.matchMedia = (query) => ({
  matches: query.includes("max-width: 767px") ? mobileMatches : false,
  media: query,
  addEventListener() {},
  removeEventListener() {},
})

const journalApi = {
  calls: [],
  entries: async () => [],
  dates: async () => [],
  documents: async () => [],
}
globalThis.__mobileCalendarApi = {
  entries(params) { journalApi.calls.push(["entries", params]); return journalApi.entries(params) },
  dates(params) { journalApi.calls.push(["dates", params]); return journalApi.dates(params) },
  documents(params) { journalApi.calls.push(["documents", params]); return journalApi.documents(params) },
}

const { MobileCalendarAgenda, MobileCalendarSection } = req(join(dir, "fixture.cjs"))
const React = req("react")
const { createRoot } = req("react-dom/client")
const { createElement } = React
after(() => {
  stop()
  win.happyDOM.close()
  rmSync(dir, { recursive: true, force: true })
})

function event(overrides) {
  return {
    id: overrides.id,
    source: overrides.source,
    task_id: overrides.task_id,
    title: overrides.title,
    description: "",
    start_at: overrides.start_at,
    end_at: overrides.end_at,
    calendar_list_id: "list",
    calendar_list_name: "仕事",
    color: "indigo",
    owner: { id: "user", initials: "Y" },
    participants: [],
    participant_response_status: null,
    can_edit: true,
    busy_only: false,
  }
}

function render(props) {
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  const calls = []
  const api = {
    container,
    calls,
    async set(next) {
      await React.act(async () => {
        root.render(createElement(MobileCalendarAgenda, {
          deliverable: null,
          eventsByDay: new Map(),
          focusedDate: new Date(2026, 11, 9),
          journalDates: [],
          journalEntries: [],
          journalState: "ready",
          loading: false,
          error: null,
          mode: "week",
          onModeChange(mode) { calls.push(["mode", mode]) },
          onOpenEvent(item) { calls.push(["open", item.id]) },
          onRetryJournal() { calls.push(["retry"]) },
          onSelectDay(date) { calls.push(["day", dayKey(date)]) },
          selectedDay: dayKey(new Date(2026, 11, 9)),
          showJournal: true,
          todayKey: dayKey(new Date(2026, 11, 9)),
          ...props,
          ...next,
        }))
      })
    },
    async press(label) {
      const button = [...container.querySelectorAll("button")].find((node) => node.textContent.trim() === label || node.getAttribute("aria-label") === label)
      assert.ok(button, label)
      await React.act(async () => button.click())
    },
    async unmount() {
      await React.act(async () => root.unmount())
      container.remove()
    },
  }
  return api
}

const today = dayKey(new Date(2026, 11, 9))
const tomorrow = dayKey(new Date(2026, 11, 10))

test("the week strip, selected day schedule, and journal stay separate", async () => {
  const events = [
    event({ id: "plan", source: "calendar", title: "打ち合わせ", start_at: "2026-12-09T01:00:00.000Z", end_at: "2026-12-09T02:00:00.000Z" }),
    event({ id: "google", source: "google_calendar", title: "外出", start_at: "2026-12-09T03:00:00.000Z", end_at: "2026-12-09T04:00:00.000Z" }),
    event({ id: "task", source: "task", task_id: "42", title: "原稿", start_at: "2026-12-09T05:00:00.000Z", end_at: "2026-12-09T06:00:00.000Z" }),
    event({ id: "holiday", source: "holiday", title: "祝日サンプル", start_at: "2026-12-09T00:00:00.000Z", end_at: "2026-12-10T00:00:00.000Z" }),
  ]
  const view = render()
  await view.set({
    eventsByDay: new Map([[today, events], [tomorrow, [event({ id: "next", source: "calendar", title: "翌日", start_at: "2026-12-10T01:00:00.000Z", end_at: "2026-12-10T02:00:00.000Z" })]]]),
    journalDates: [dayKey(new Date(2026, 11, 8))],
    journalEntries: [{ id: "j1", entry_date: today, mode: "focus", title: "朝のメモ", body: "本文", created_at: "2026-12-09T00:30:00.000Z", updated_at: "2026-12-09T00:30:00.000Z" }],
    deliverable: { id: "9", title: "公開前の原稿" },
  })
  const schedule = view.container.querySelector("#mobile-schedule-heading")?.closest("section")
  const journal = view.container.querySelector("#mobile-journal-heading")?.closest("section")
  assert.ok(schedule)
  assert.ok(journal)
  assert.match(schedule.textContent, /今日の予定/)
  assert.match(schedule.textContent, /4件/)
  assert.match(schedule.textContent, /予定/)
  assert.match(schedule.textContent, /Google カレンダー/)
  assert.match(schedule.textContent, /タスクの期限/)
  assert.match(schedule.textContent, /祝日/)
  assert.doesNotMatch(journal.textContent, /打ち合わせ|外出|原稿|祝日サンプル/)
  assert.match(journal.textContent, /その日のジャーナル/)
  assert.match(journal.textContent, /朝のメモ/)
  assert.equal(journal.textContent.includes("確認して確定"), false)
  assert.equal(journal.textContent.includes("未確定"), false)
  assert.equal(view.container.querySelector('a[href="/journal?date=' + today + '"]')?.textContent, "ジャーナルを開く")
  const deliverable = view.container.querySelector('a[href="/documents/9"]')
  assert.equal(deliverable?.textContent, "制作物へ進む")
  assert.equal([...view.container.querySelectorAll("a")].filter((node) => node.textContent === "制作物へ進む").length, 1)
  const selected = view.container.querySelector('[aria-pressed="true"]')
  assert.match(selected?.getAttribute("aria-label") ?? "", /12月9日/)
  const marked = [...view.container.querySelectorAll('[aria-label*="予定または記録あり"]')]
  assert.ok(marked.some((node) => node.getAttribute("aria-label").includes("12月8日")))
  assert.ok(marked.some((node) => node.getAttribute("aria-label").includes("12月10日")))
  assert.equal(view.container.querySelector('a[href="/tasks/42"]')?.textContent.includes("原稿"), true)
  await view.press("前の週")
  assert.deepEqual(view.calls.at(-1), ["day", dayKey(new Date(2026, 11, 2))])
  await view.unmount()
})

test("month view returns to the selected day and an empty journal stays separate", async () => {
  const view = render()
  await view.set({})
  assert.match(view.container.textContent, /この日の予定はありません/)
  assert.match(view.container.textContent, /この日の記録はまだありません/)
  assert.equal(view.container.textContent.includes("制作物へ進む"), false)
  assert.equal(view.container.textContent.includes("確認して確定"), false)
  await view.press("月表示")
  assert.deepEqual(view.calls.at(-1), ["mode", "month"])
  await view.set({ mode: "month" })
  assert.equal(view.container.querySelector("#mobile-journal-heading"), null)
  assert.ok(view.container.querySelector('[aria-label="12月9日"]') || [...view.container.querySelectorAll("button")].some((node) => (node.getAttribute("aria-label") ?? "").includes("12月9日")))
  const day = [...view.container.querySelectorAll("button")].find((node) => (node.getAttribute("aria-label") ?? "").startsWith("2026年12月10日"))
  assert.ok(day)
  await React.act(async () => day.click())
  assert.deepEqual(view.calls.at(-2), ["day", tomorrow])
  assert.deepEqual(view.calls.at(-1), ["mode", "week"])
  await view.unmount()
})

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function entry(id, day, title) {
  return { id, entry_date: day, mode: "focus", title, body: "", created_at: `${day}T00:30:00.000Z`, updated_at: `${day}T00:30:00.000Z` }
}

function mount(component, baseProps) {
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  const selected = []
  const api_ = {
    container,
    selected,
    async set(next = {}) {
      await React.act(async () => {
        root.render(createElement(component, {
          ...baseProps,
          onSelectDay(date) { selected.push(dayKey(date)) },
          ...next,
        }))
      })
      await React.act(async () => { await new Promise((r) => setTimeout(r, 0)) })
    },
    async unmount() {
      await React.act(async () => root.unmount())
      container.remove()
    },
  }
  return api_
}

const dec28 = dayKey(new Date(2026, 11, 28))
const jan1 = dayKey(new Date(2027, 0, 1))

function sectionProps(day) {
  return {
    eventsByDay: new Map(),
    focusedDate: new Date(`${day}T00:00:00`),
    selectedDay: day,
    todayKey: dec28,
    loading: false,
    error: null,
    onOpenEvent() {},
    showJournal: true,
  }
}

function journalSection(container) {
  return container.querySelector("#mobile-journal-heading")?.closest("section") ?? null
}

test("m1: the mobile Google range covers the neighbouring month inside a cross-month week", () => {
  // 2026-12-28 is a Monday; its Sunday-start week runs 12/27 - 2027-01-02.
  const month = googleCalendarMonthRange(dec28)
  const before = googleCalendarVisibleRange(dec28, "month")
  assert.deepEqual(before, month)
  const week = googleCalendarWeekRange(dec28)
  const after = googleCalendarMobileVisibleRange(dec28, "month")
  const jan1Noon = new Date(2027, 0, 1, 12).getTime()
  const jan2Noon = new Date(2027, 0, 2, 12).getTime()
  assert.ok(new Date(before.end_at).getTime() <= jan1Noon, "old range stopped at the end of December")
  for (const t of [jan1Noon, jan2Noon]) {
    assert.ok(new Date(after.start_at).getTime() <= t && t < new Date(after.end_at).getTime())
  }
  // The focused month stays covered too, and the range starts no later than either input.
  assert.equal(after.start_at, month.start_at)
  assert.equal(after.end_at, week.end_at)

  // A week that crosses into the previous month (2027-01-01 is a Friday; week 2026-12-27 - 2027-01-02).
  const janRange = googleCalendarMobileVisibleRange(jan1, "month")
  const dec30Noon = new Date(2026, 11, 30, 12).getTime()
  assert.ok(new Date(janRange.start_at).getTime() <= dec30Noon)
  assert.equal(janRange.end_at, googleCalendarMonthRange(jan1).end_at)

  // A week inside one month does not widen the range.
  const dec9 = dayKey(new Date(2026, 11, 9))
  assert.deepEqual(googleCalendarMobileVisibleRange(dec9, "month"), googleCalendarMonthRange(dec9))
})

test("m1: CalendarClient's viewport switch widens the Google range on mobile only", () => {
  // CalendarClient computes its Google range with googleCalendarRangeForViewport(day, view, isMobileViewport).
  for (const view of ["day", "week", "month", "year"]) {
    for (const day of [dec28, jan1, dayKey(new Date(2026, 11, 9))]) {
      assert.deepEqual(
        googleCalendarRangeForViewport(day, view, false),
        googleCalendarVisibleRange(day, view),
        `PC keeps the existing range (${view}, ${day})`,
      )
      assert.deepEqual(
        googleCalendarRangeForViewport(day, view, true),
        googleCalendarMobileVisibleRange(day, view),
        `mobile uses the widened range (${view}, ${day})`,
      )
    }
  }
  // On a cross-month week the two differ, so reverting the switch would be caught.
  const jan1Noon = new Date(2027, 0, 1, 12).getTime()
  assert.ok(new Date(googleCalendarRangeForViewport(dec28, "month", false).end_at).getTime() <= jan1Noon)
  assert.ok(new Date(googleCalendarRangeForViewport(dec28, "month", true).end_at).getTime() > jan1Noon)

  // Source contract: CalendarClient must go through the selector with its mobile flag.
  const source = readFileSync(new URL("../../components/calendar/CalendarClient.tsx", import.meta.url), "utf8")
  assert.match(source, /googleCalendarRangeForViewport\(dayKey\(focusedDate\), view, isMobileViewport\)/)
  assert.doesNotMatch(source, /\bgoogleCalendarVisibleRange\(/)
  assert.doesNotMatch(source, /\bgoogleCalendarMobileVisibleRange\(/)
})

test("m1: the week strip marks a Google event on a neighbouring-month day", async () => {
  const google = {
    id: "g-jan1",
    source: "google_calendar",
    title: "年始の予定",
    description: "",
    start_at: "2027-01-01T01:00:00.000Z",
    end_at: "2027-01-01T02:00:00.000Z",
    calendar_list_id: null,
    calendar_list_name: "",
    color: "indigo",
    owner: { id: "user", initials: "Y" },
    participants: [],
    participant_response_status: null,
    can_edit: false,
    busy_only: false,
  }
  const view = mount(MobileCalendarAgenda, {
    deliverable: null,
    eventsByDay: new Map([[jan1, [google]]]),
    focusedDate: new Date(2026, 11, 28),
    journalDates: [],
    journalEntries: [],
    journalState: "ready",
    loading: false,
    error: null,
    mode: "week",
    onModeChange() {},
    onOpenEvent() {},
    onRetryJournal() {},
    selectedDay: dec28,
    showJournal: true,
    todayKey: dec28,
  })
  await view.set()
  const strip = view.container.querySelector('[aria-label="週の日付"]')
  const jan1Button = [...strip.querySelectorAll("button")].find((node) => (node.getAttribute("aria-label") ?? "").includes("1月1日"))
  assert.ok(jan1Button)
  assert.match(jan1Button.getAttribute("aria-label"), /予定または記録あり/)
  await view.unmount()
})

test("m2: an error hides the empty schedule text and the 0件 count", async () => {
  const base = {
    deliverable: null,
    eventsByDay: new Map(),
    focusedDate: new Date(2026, 11, 9),
    journalDates: [],
    journalEntries: [],
    journalState: "ready",
    loading: false,
    mode: "week",
    onModeChange() {},
    onOpenEvent() {},
    onRetryJournal() {},
    selectedDay: dayKey(new Date(2026, 11, 9)),
    showJournal: false,
    todayKey: dayKey(new Date(2026, 11, 9)),
  }
  const view = mount(MobileCalendarAgenda, base)
  await view.set({ error: null })
  assert.match(view.container.textContent, /この日の予定はありません/)
  assert.match(view.container.textContent, /0件/)
  await view.set({ error: "カレンダーを読み込めませんでした" })
  assert.doesNotMatch(view.container.textContent, /この日の予定はありません/)
  assert.doesNotMatch(view.container.textContent, /0件/)
  await view.set({ error: null, loading: true })
  assert.match(view.container.textContent, /予定を読み込んでいます/)
  await view.unmount()
})

test("MobileCalendarSection discards a stale journal result after switching days", async () => {
  mobileMatches = true
  journalApi.calls = []
  const first = deferred()
  const second = deferred()
  journalApi.entries = (params) => (params.date === dec28 ? first.promise : second.promise)
  journalApi.dates = async () => []
  journalApi.documents = async () => []
  const view = mount(MobileCalendarSection, sectionProps(dec28))
  await view.set()
  assert.match(journalSection(view.container).textContent, /ジャーナルを読み込んでいます/)

  const dec29 = dayKey(new Date(2026, 11, 29))
  await view.set({ selectedDay: dec29, focusedDate: new Date(2026, 11, 29) })
  await React.act(async () => { second.resolve([entry("new", dec29, "29日のメモ")]) })
  await React.act(async () => { await new Promise((r) => setTimeout(r, 0)) })
  assert.match(journalSection(view.container).textContent, /29日のメモ/)

  // The older day's request finishes late and must not replace the selected day.
  await React.act(async () => { first.resolve([entry("old", dec28, "28日のメモ")]) })
  await React.act(async () => { await new Promise((r) => setTimeout(r, 0)) })
  assert.match(journalSection(view.container).textContent, /29日のメモ/)
  assert.doesNotMatch(journalSection(view.container).textContent, /28日のメモ/)
  await view.unmount()
})

test("MobileCalendarSection shows the journal error and retries on 再読み込み", async () => {
  mobileMatches = true
  journalApi.calls = []
  let fail = true
  journalApi.entries = async (params) => {
    if (fail) throw new Error("network")
    return [entry("ok", params.date, "再取得したメモ")]
  }
  journalApi.dates = async () => []
  journalApi.documents = async () => []
  const view = mount(MobileCalendarSection, sectionProps(dec28))
  await view.set()
  let journal = journalSection(view.container)
  assert.match(journal.textContent, /ジャーナルを読み込めませんでした/)
  const retry = [...journal.querySelectorAll("button")].find((node) => node.textContent.trim() === "もう一度試す")
  assert.ok(retry)
  const before = journalApi.calls.filter((call) => call[0] === "entries").length
  fail = false
  await React.act(async () => retry.click())
  await React.act(async () => { await new Promise((r) => setTimeout(r, 0)) })
  journal = journalSection(view.container)
  assert.doesNotMatch(journal.textContent, /ジャーナルを読み込めませんでした/)
  assert.match(journal.textContent, /再取得したメモ/)
  assert.equal(journalApi.calls.filter((call) => call[0] === "entries").length, before + 1)
  await view.unmount()
})

test("MobileCalendarSection on a Project calendar does not fetch or show the personal journal", async () => {
  mobileMatches = true
  journalApi.calls = []
  journalApi.entries = async () => [entry("p", dec28, "個人のメモ")]
  const view = mount(MobileCalendarSection, { ...sectionProps(dec28), showJournal: false })
  await view.set()
  assert.equal(journalSection(view.container), null)
  assert.doesNotMatch(view.container.textContent, /その日のジャーナル|個人のメモ|制作物へ進む/)
  assert.equal(journalApi.calls.length, 0)
  await view.unmount()
})

test("MobileCalendarSection does not fetch the journal on a PC-width viewport", async () => {
  mobileMatches = false
  journalApi.calls = []
  const view = mount(MobileCalendarSection, sectionProps(dec28))
  await view.set()
  assert.equal(journalApi.calls.length, 0)
  await view.unmount()
  mobileMatches = true
})
