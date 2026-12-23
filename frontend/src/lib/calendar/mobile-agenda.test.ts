import assert from "node:assert/strict"
import test from "node:test"
import { dayKey } from "./dates.ts"
import { calendarEventKind, journalDayLinkLabel, scheduleHeading, weekDays } from "./mobile-agenda.ts"
import type { CalendarEventItem } from "../../types/calendar.ts"

function event(source: CalendarEventItem["source"]): CalendarEventItem {
  return {
    id: source,
    source,
    title: source,
    description: "",
    start_at: "2026-12-09T01:00:00.000Z",
    end_at: "2026-12-09T02:00:00.000Z",
    calendar_list_id: null,
    calendar_list_name: "",
    color: "indigo",
    owner: { id: "user", initials: "Y" },
    participants: [],
    participant_response_status: null,
    can_edit: true,
    busy_only: source === "busy",
  }
}

test("calendar rows use the four mobile kind labels", () => {
  assert.equal(calendarEventKind(event("calendar")), "予定")
  assert.equal(calendarEventKind(event("busy")), "予定")
  assert.equal(calendarEventKind(event("google_calendar")), "Google カレンダー")
  assert.equal(calendarEventKind(event("task")), "タスクの期限")
  assert.equal(calendarEventKind(event("holiday")), "祝日")
})

test("the schedule heading names today and another selected day", () => {
  const today = dayKey(new Date(2026, 11, 9))
  assert.equal(scheduleHeading(today, today), "今日の予定")
  const other = dayKey(new Date(2026, 11, 10))
  assert.match(scheduleHeading(other, today), /12月10日の予定/)
})

test("a week strip starts on Sunday and a journal link adds the count only when records exist", () => {
  const days = weekDays(dayKey(new Date(2026, 11, 9)))
  assert.equal(days.length, 7)
  assert.equal(days[0].getDay(), 0)
  assert.equal(days[3].getDate(), 9)
  assert.equal(journalDayLinkLabel(null), "この日のジャーナルを見る →")
  assert.equal(journalDayLinkLabel(0), "この日のジャーナルを見る →")
  assert.equal(journalDayLinkLabel(2), "この日のジャーナルを見る · 2件 →")
})
