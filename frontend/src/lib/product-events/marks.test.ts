import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  REVISIT_MIN_INTERVAL_MS,
  localDayKey,
  markRevisitSent,
  shouldSendRevisit,
} from "./marks.ts"

describe("localDayKey", () => {
  it("formats the local calendar day", () => {
    assert.equal(localDayKey(new Date(2026, 0, 5, 23, 59)), "2026-01-05")
    assert.equal(localDayKey(new Date(2026, 11, 31)), "2026-12-31")
  })
})

describe("shouldSendRevisit", () => {
  const first = new Date(2026, 9, 4, 8, 0, 0) // 2026-10-04 08:00 local
  const marks = { "u1:7": first.toISOString() }

  it("sends the first view for a mark key", () => {
    assert.equal(shouldSendRevisit({}, "u1:7", first), true)
    assert.equal(shouldSendRevisit(marks, "u1:8", first), true)
  })

  it("suppresses a same-day revisit inside the minimum interval", () => {
    const within = new Date(first.getTime() + REVISIT_MIN_INTERVAL_MS - 1)
    assert.equal(shouldSendRevisit(marks, "u1:7", within), false)
  })

  it("sends a same-day revisit at or past the minimum interval", () => {
    const after = new Date(first.getTime() + REVISIT_MIN_INTERVAL_MS)
    assert.equal(shouldSendRevisit(marks, "u1:7", after), true)
  })

  it("sends a revisit on a new local day even inside the interval", () => {
    const lateNight = new Date(2026, 9, 4, 23, 0)
    const pastMidnight = new Date(2026, 9, 5, 1, 0)
    const evening = { "u1:7": lateNight.toISOString() }
    assert.equal(shouldSendRevisit(evening, "u1:7", pastMidnight), true)
  })

  it("scopes marks per account", () => {
    assert.equal(shouldSendRevisit(marks, "u2:7", first), true)
  })
})

describe("markRevisitSent", () => {
  it("records the sent timestamp and prunes marks from other days", () => {
    const marks = {
      "u1:7": new Date(2026, 9, 3, 20, 0).toISOString(), // previous day
      "u1:8": new Date(2026, 9, 4, 8, 0).toISOString(), // same day
      "u1:9": "not-a-date", // unparsable
    }
    const sent = new Date(2026, 9, 4, 14, 0)
    const next = markRevisitSent(marks, "u1:7", sent)
    assert.deepEqual(next, {
      "u1:8": new Date(2026, 9, 4, 8, 0).toISOString(),
      "u1:7": sent.toISOString(),
    })
  })
})
