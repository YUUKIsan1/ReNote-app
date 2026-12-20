import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  WEEKDAY_LABELS,
  dayKey,
  monthDays,
  normalizeEventDate,
  sameMonth,
  startOfMonth,
  weekRangeLabel,
  clampDayToMonth,
  overlappingDayKeys,
} from "./dates.ts"

describe("monthDays", () => {
  it("returns 42 cells starting on Sunday for August 2026", () => {
    const days = monthDays(new Date(2026, 7, 1))
    assert.equal(days.length, 42)
    assert.equal(days[0].getDay(), 0)
    assert.equal(dayKey(days[0]), "2026-07-26")
    assert.equal(dayKey(days[6]), "2026-08-01")
    assert.equal(dayKey(days[36]), "2026-08-31")
  })

  it("keeps weekday labels Sunday-first", () => {
    assert.deepEqual([...WEEKDAY_LABELS], ["日", "月", "火", "水", "木", "金", "土"])
  })
})

describe("normalizeEventDate", () => {
  it("keeps a valid calendar date", () => {
    assert.equal(normalizeEventDate("2026-08-18"), "2026-08-18")
  })

  it("falls back to dayKey when the query is missing or invalid", () => {
    const today = dayKey(new Date())
    assert.equal(normalizeEventDate(), today)
    assert.equal(normalizeEventDate("18"), today)
  })
})

describe("sameMonth", () => {
  it("treats August 17 as in August 2026", () => {
    const month = startOfMonth(new Date(2026, 7, 17))
    assert.equal(sameMonth(new Date(2026, 7, 17), month), true)
    assert.equal(sameMonth(new Date(2026, 6, 31), month), false)
  })
})

describe("weekRangeLabel", () => {
  it("omits the end month when the week stays in one month", () => {
    assert.equal(
      weekRangeLabel(new Date(2026, 7, 17), new Date(2026, 7, 23)),
      "8月17日〜23日",
    )
  })

  it("includes both months when the week crosses a boundary", () => {
    assert.equal(
      weekRangeLabel(new Date(2026, 7, 31), new Date(2026, 8, 6)),
      "8月31日〜9月6日",
    )
  })
})

describe("clampDayToMonth", () => {
  it("keeps the same day number when the month has that day", () => {
    assert.equal(dayKey(clampDayToMonth(new Date(2026, 7, 19), new Date(2026, 8, 1))), "2026-09-19")
  })

  it("clamps August 31 to February 28 in 2026", () => {
    assert.equal(dayKey(clampDayToMonth(new Date(2026, 7, 31), new Date(2026, 1, 1))), "2026-02-28")
  })

  it("keeps August 19 when moving to the next year", () => {
    assert.equal(dayKey(clampDayToMonth(new Date(2026, 7, 19), new Date(2027, 7, 1))), "2027-08-19")
  })

  it("clamps Feb 29 to Feb 28 in a non-leap year", () => {
    assert.equal(dayKey(clampDayToMonth(new Date(2024, 1, 29), new Date(2025, 1, 1))), "2025-02-28")
  })
})

describe("overlappingDayKeys", () => {
  it("keeps a same-day event on one day", () => {
    assert.deepEqual(overlappingDayKeys("2026-08-19T09:00:00", "2026-08-19T10:00:00"), [
      "2026-08-19",
    ])
  })

  it("puts an overnight event on both days", () => {
    assert.deepEqual(overlappingDayKeys("2026-08-19T22:00:00", "2026-08-20T01:00:00"), [
      "2026-08-19",
      "2026-08-20",
    ])
  })
})
