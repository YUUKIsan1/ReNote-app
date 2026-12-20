import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { googleCalendarVisibilityFromValue } from "./visibility.ts"

describe("Google Calendar visibility", () => {
  it("defaults to visible until the user explicitly hides Google events", () => {
    assert.equal(googleCalendarVisibilityFromValue(null), true)
    assert.equal(googleCalendarVisibilityFromValue("true"), true)
    assert.equal(googleCalendarVisibilityFromValue("false"), false)
  })
})
