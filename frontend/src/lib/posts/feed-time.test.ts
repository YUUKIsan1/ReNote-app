import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { formatPostFeedTime } from "./feed-time.ts"

describe("formatPostFeedTime", () => {
  const now = Date.parse("2026-09-21T15:00:00Z")

  it("uses compact relative labels for recent posts", () => {
    assert.equal(formatPostFeedTime("2026-09-21T14:59:30Z", now), "たった今")
    assert.equal(formatPostFeedTime("2026-09-21T14:12:00Z", now), "48分前")
    assert.equal(formatPostFeedTime("2026-09-21T03:00:00Z", now), "12時間前")
    assert.equal(formatPostFeedTime("2026-09-19T15:00:00Z", now), "2日前")
  })

  it("falls back to a calendar date after a week", () => {
    assert.match(formatPostFeedTime("2026-09-01T15:00:00Z", now), /\d/)
  })
})
