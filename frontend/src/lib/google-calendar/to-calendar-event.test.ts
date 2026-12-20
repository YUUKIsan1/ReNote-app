import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { googleEventToCalendarItem } from "./to-calendar-event.ts"

describe("googleEventToCalendarItem", () => {
  it("maps a Google event onto the calendar item contract as read-only", () => {
    const item = googleEventToCalendarItem({
      id: "google:abc",
      source: "google_calendar",
      title: "週次",
      description: "同期",
      start_at: "2026-09-22T01:00:00+09:00",
      end_at: "2026-09-22T02:00:00+09:00",
      calendar_list_id: null,
      calendar_list_name: "仕事",
      color: "rose",
      busy_only: false,
      can_edit: false,
    })

    assert.equal(item.source, "google_calendar")
    assert.equal(item.can_edit, false)
    assert.equal(item.title, "週次")
    assert.equal(item.calendar_list_name, "Google カレンダー")
    assert.equal(item.color, "sky")
  })
})
