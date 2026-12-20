import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  canCreateEvent,
  eventEndAt,
  eventRangeLabel,
  eventStartAt,
  formatClockTime,
} from "./event-create.ts"

describe("canCreateEvent", () => {
  it("requires a title, label, and valid start", () => {
    assert.equal(
      canCreateEvent({
        title: "週次レビュー",
        labelId: "label-1",
        date: "2026-08-18",
        startTime: "09:00",
      }),
      true,
    )
    assert.equal(
      canCreateEvent({
        title: "  ",
        labelId: "label-1",
        date: "2026-08-18",
        startTime: "09:00",
      }),
      false,
    )
    assert.equal(
      canCreateEvent({
        title: "週次レビュー",
        labelId: null,
        date: "2026-08-18",
        startTime: "09:00",
      }),
      false,
    )
  })
})

describe("event range", () => {
  it("ends 30 minutes after 09:00", () => {
    const start = eventStartAt("2026-08-18", "09:00")
    const end = eventEndAt(start, 30)
    assert.equal(start.getHours(), 9)
    assert.equal(end.getHours(), 9)
    assert.equal(end.getMinutes(), 30)
  })

  it("formats a 14:00-15:00 range", () => {
    const start = eventStartAt("2026-08-17", "14:00")
    assert.equal(formatClockTime(start), "14:00")
    assert.equal(eventRangeLabel("2026-08-17", "14:00", 60), "8月17日(月) 14:00–15:00")
  })
})
