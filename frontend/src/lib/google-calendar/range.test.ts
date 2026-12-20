import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  googleCalendarDayRange,
  googleCalendarMonthRange,
  googleCalendarVisibleRange,
  googleCalendarWeekRange,
  parseGoogleCalendarVisibleView,
} from "./range.ts"

describe("google calendar ranges", () => {
  it("builds a one-day window", () => {
    const range = googleCalendarDayRange("2026-09-04")
    assert.ok(new Date(range.end_at).getTime() > new Date(range.start_at).getTime())
  })

  it("builds a Sunday-start week window", () => {
    const range = googleCalendarWeekRange("2026-09-04")
    const start = new Date(range.start_at)
    const end = new Date(range.end_at)
    assert.equal(start.getDay(), 0)
    assert.equal(Math.round((end.getTime() - start.getTime()) / 86400000), 7)
  })

  it("builds a month window and uses it for the month view", () => {
    const range = googleCalendarMonthRange("2026-09-22")
    assert.equal(new Date(range.start_at).getDate(), 1)
    assert.ok(new Date(range.end_at).getTime() > new Date(range.start_at).getTime())
    assert.deepEqual(googleCalendarVisibleRange("2026-09-22", "month"), range)
    assert.deepEqual(googleCalendarVisibleRange("2026-09-22", "week"), googleCalendarWeekRange("2026-09-22"))
    assert.equal(parseGoogleCalendarVisibleView("month"), "month")
    assert.equal(parseGoogleCalendarVisibleView("unknown"), "day")
  })

  it("keeps the year overview within the focused month until pagination is available", () => {
    assert.deepEqual(
      googleCalendarVisibleRange("2026-09-22", "year"),
      googleCalendarMonthRange("2026-09-22"),
    )
  })
})
