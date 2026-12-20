import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { googleCalendarEventDateLabel } from "./event-detail.ts"

describe("Google Calendar event detail", () => {
  it("labels Google's exclusive one-day range as all day", () => {
    assert.equal(
      googleCalendarEventDateLabel(
        "2026-09-23T00:00:00+09:00",
        "2026-09-24T00:00:00+09:00",
      ),
      "9月23日(水) 終日",
    )
  })

  it("shows the inclusive final date for a multi-day all-day event", () => {
    assert.equal(
      googleCalendarEventDateLabel(
        "2026-09-23T00:00:00+09:00",
        "2026-09-26T00:00:00+09:00",
      ),
      "9月23日(水)〜9月25日(金) 終日",
    )
  })

  it("shows both dates for a multi-day timed event", () => {
    assert.equal(
      googleCalendarEventDateLabel(
        "2026-09-23T23:00:00+09:00",
        "2026-09-24T01:00:00+09:00",
      ),
      "9月23日(水) 23:00 - 9月24日(木) 01:00",
    )
  })
})
