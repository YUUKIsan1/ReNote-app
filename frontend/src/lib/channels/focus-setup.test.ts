import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  dailyFocusProgress,
  formatCountdown,
  formatSignedTimer,
  normalizeFocusSetup,
  plannedSeconds,
  sessionEndAt,
  setCount,
  stepMinutes,
} from "./focus-setup.ts"

describe("channel focus setup", () => {
  it("keeps 25 / 5 / 75 inside the API-safe range", () => {
    const setup = normalizeFocusSetup()
    assert.equal(setup.focusMinutes, 25)
    assert.equal(setup.breakMinutes, 5)
    assert.equal(setup.dailyGoalMinutes, 75)
    assert.equal(plannedSeconds(setup.focusMinutes), 1_500)
  })

  it("steps focus minutes without dropping below 5", () => {
    assert.equal(stepMinutes(5, -5, { min: 5, max: 120 }), 5)
    assert.equal(stepMinutes(25, 5, { min: 5, max: 120 }), 30)
  })

  it("counts today's sets from the daily goal", () => {
    assert.equal(setCount(75, 25), 3)
    const progress = dailyFocusProgress({
      todaySeconds: 0,
      sessionElapsedSeconds: 60,
      dailyGoalMinutes: 75,
      focusMinutes: 25,
    })
    assert.equal(progress.todayMinutes, 1)
    assert.equal(progress.remainingMinutes, 74)
    assert.equal(progress.currentSet, 1)
    assert.equal(progress.totalSets, 3)
  })

  it("formats overtime and the session end clock", () => {
    assert.equal(formatCountdown(1499), "24:59")
    assert.equal(formatSignedTimer(0), "+00:00")
    assert.equal(formatSignedTimer(192), "+03:12")
    const end = sessionEndAt(new Date(2026, 7, 21, 14, 32, 0), 25 * 60)
    assert.equal(end.getHours(), 14)
    assert.equal(end.getMinutes(), 57)
  })
})
