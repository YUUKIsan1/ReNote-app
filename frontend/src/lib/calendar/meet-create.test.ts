import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  addMeetCandidate,
  meetCandidateLabel,
  meetCandidateStarts,
  meetEventDescription,
  removeMeetCandidate,
} from "./meet-create.ts"
import { canCreateMeet } from "./event-create.ts"

describe("addMeetCandidate", () => {
  it("adds a unique valid date in order", () => {
    assert.deepEqual(addMeetCandidate(["2026-08-18"], "2026-08-20"), [
      "2026-08-18",
      "2026-08-20",
    ])
    assert.deepEqual(addMeetCandidate(["2026-08-20"], "2026-08-18"), [
      "2026-08-18",
      "2026-08-20",
    ])
  })

  it("ignores duplicates and invalid dates", () => {
    assert.deepEqual(addMeetCandidate(["2026-08-18"], "2026-08-18"), ["2026-08-18"])
    assert.deepEqual(addMeetCandidate(["2026-08-18"], "18"), ["2026-08-18"])
  })
})

describe("removeMeetCandidate", () => {
  it("does not remove the required date", () => {
    assert.deepEqual(
      removeMeetCandidate(["2026-08-18", "2026-08-20"], "2026-08-18", "2026-08-18"),
      ["2026-08-18", "2026-08-20"],
    )
  })

  it("removes optional extra dates", () => {
    assert.deepEqual(
      removeMeetCandidate(["2026-08-18", "2026-08-20"], "2026-08-20", "2026-08-18"),
      ["2026-08-18"],
    )
  })
})

describe("canCreateMeet", () => {
  it("requires a label, candidates, participants, and a valid start", () => {
    const valid = {
      labelId: "label-1",
      candidates: ["2026-08-18"],
      startTime: "09:00",
      participantIds: ["user-1"],
    }
    assert.equal(canCreateMeet(valid), true)
    assert.equal(canCreateMeet({ ...valid, labelId: null }), false)
    assert.equal(canCreateMeet({ ...valid, candidates: [] }), false)
    assert.equal(canCreateMeet({ ...valid, participantIds: [] }), false)
    assert.equal(canCreateMeet({ ...valid, startTime: "xx" }), false)
  })
})

describe("meetCandidateStarts", () => {
  it("converts each candidate date to an ISO start time in order", () => {
    const starts = meetCandidateStarts(["2026-08-20", "2026-08-18"], "09:00")
    assert.equal(starts.length, 2)
    assert.equal(new Date(starts[0]).getTime(), new Date("2026-08-18T09:00:00").getTime())
    assert.equal(new Date(starts[1]).getTime(), new Date("2026-08-20T09:00:00").getTime())
    assert.match(starts[0], /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
  })

  it("skips dates that cannot produce a valid start", () => {
    assert.deepEqual(meetCandidateStarts(["not-a-date"], "09:00"), [])
  })
})

describe("meetCandidateLabel", () => {
  it("formats an ISO candidate as a Japanese day and time label", () => {
    assert.match(meetCandidateLabel(new Date("2026-08-18T09:00:00").toISOString()), /8月18日.*09:00/)
  })

  it("returns the raw value for unparseable input", () => {
    assert.equal(meetCandidateLabel("invalid"), "invalid")
  })
})

describe("meetEventDescription", () => {
  it("puts the note above sorted candidate lines", () => {
    assert.equal(
      meetEventDescription("週次", ["2026-08-20", "2026-08-18"], "09:00", 30),
      "週次\n候補: 2026-08-18 09:00 / 30分\n候補: 2026-08-20 09:00 / 30分",
    )
  })
})
