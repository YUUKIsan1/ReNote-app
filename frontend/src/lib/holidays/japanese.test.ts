import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  japaneseHolidayItems,
  japaneseHolidays,
  mergeHolidayItems,
  withoutHolidayItems,
} from "./japanese.ts"
import { japaneseHolidaysVisibilityFromValue } from "./visibility.ts"
import type { CalendarEventItem } from "../../types/calendar.ts"

function holidayMap(year: number): Map<string, string> {
  return new Map(japaneseHolidays(year).map((holiday) => [holiday.key, holiday.name]))
}

describe("japaneseHolidays", () => {
  it("returns the 2026 national holidays including happy-mondays and equinoxes", () => {
    const holidays = holidayMap(2026)
    assert.equal(holidays.get("2026-01-01"), "元日")
    assert.equal(holidays.get("2026-01-12"), "成人の日")
    assert.equal(holidays.get("2026-02-11"), "建国記念の日")
    assert.equal(holidays.get("2026-02-23"), "天皇誕生日")
    assert.equal(holidays.get("2026-03-20"), "春分の日")
    assert.equal(holidays.get("2026-04-29"), "昭和の日")
    assert.equal(holidays.get("2026-05-03"), "憲法記念日")
    assert.equal(holidays.get("2026-05-04"), "みどりの日")
    assert.equal(holidays.get("2026-05-05"), "こどもの日")
    assert.equal(holidays.get("2026-07-20"), "海の日")
    assert.equal(holidays.get("2026-08-11"), "山の日")
    assert.equal(holidays.get("2026-09-21"), "敬老の日")
    assert.equal(holidays.get("2026-09-23"), "秋分の日")
    assert.equal(holidays.get("2026-10-12"), "スポーツの日")
    assert.equal(holidays.get("2026-11-03"), "文化の日")
    assert.equal(holidays.get("2026-11-23"), "勤労感謝の日")
  })

  it("marks the sandwiched weekday as 国民の休日", () => {
    const holidays = holidayMap(2026)
    assert.equal(holidays.get("2026-09-22"), "国民の休日")
  })

  it("marks the next non-holiday weekday as 振替休日 for Sunday holidays", () => {
    const holidays = holidayMap(2026)
    // 2026-05-03 (Sun) → 05-04/05-05 are holidays, so 05-06 becomes the substitute
    assert.equal(holidays.get("2026-05-06"), "振替休日")
  })

  it("marks 振替休日 after a single Sunday holiday", () => {
    const holidays = holidayMap(2025)
    // 2025-11-23 (Sun) 勤労感謝の日 → 11-24 is the substitute
    assert.equal(holidays.get("2025-11-24"), "振替休日")
  })
})

describe("japaneseHolidayItems", () => {
  it("builds all-day non-editable holiday items inside the range", () => {
    const items = japaneseHolidayItems("2026-01-01T00:00:00+09:00", "2026-02-01T00:00:00+09:00")
    assert.equal(items.length, 2)
    const newYear = items.find((item) => item.title === "元日")
    assert.ok(newYear)
    assert.equal(newYear.id, "holiday:2026-01-01")
    assert.equal(newYear.source, "holiday")
    assert.equal(newYear.can_edit, false)
    assert.equal(newYear.calendar_list_name, "祝日")
    assert.equal(new Date(newYear.start_at).getHours(), 0)
    assert.equal(
      new Date(newYear.end_at).getTime() - new Date(newYear.start_at).getTime(),
      24 * 60 * 60 * 1000,
    )
  })

  it("excludes holidays outside the range", () => {
    const items = japaneseHolidayItems("2026-06-01T00:00:00+09:00", "2026-07-01T00:00:00+09:00")
    assert.equal(items.length, 0)
  })
})

describe("mergeHolidayItems", () => {
  const holidayItem = japaneseHolidayItems("2026-01-01T00:00:00+09:00", "2026-01-02T00:00:00+09:00")[0]
  const baseItem: CalendarEventItem = {
    id: "42",
    source: "calendar",
    title: "会議",
    description: "",
    start_at: "2026-01-01T10:00:00+09:00",
    end_at: "2026-01-01T11:00:00+09:00",
    calendar_list_id: "1",
    calendar_list_name: "仕事",
    color: "indigo",
    owner: { id: "1", initials: "U" },
    participants: [],
    participant_response_status: null,
    can_edit: true,
    busy_only: false,
  }

  it("strips previous holiday items before merging", () => {
    const merged = mergeHolidayItems([baseItem, holidayItem], [])
    assert.deepEqual(merged, [baseItem])
  })

  it("appends holiday items without dropping other sources", () => {
    const merged = mergeHolidayItems([baseItem], [holidayItem])
    assert.equal(merged.length, 2)
    assert.equal(merged[1].id, holidayItem.id)
  })

  it("withoutHolidayItems removes only holiday items", () => {
    const remaining = withoutHolidayItems([baseItem, holidayItem])
    assert.deepEqual(remaining, [baseItem])
  })
})

describe("japaneseHolidaysVisibilityFromValue", () => {
  it("defaults to visible when unset and honors explicit off", () => {
    assert.equal(japaneseHolidaysVisibilityFromValue(null), true)
    assert.equal(japaneseHolidaysVisibilityFromValue("false"), false)
    assert.equal(japaneseHolidaysVisibilityFromValue("true"), true)
  })
})
