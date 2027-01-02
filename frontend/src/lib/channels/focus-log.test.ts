import assert from "node:assert/strict"
import test from "node:test"
import { channelTimeline, focusEstimate, focusLogText } from "./focus-log.ts"

test("member estimates round up and distinguish pauses and overtime", () => {
  const session = { status: "running" as const, planned_seconds: 1500, elapsed_seconds: 1439 }
  assert.equal(focusEstimate(session), "残り 2分")
  assert.equal(focusEstimate({ ...session, elapsed_seconds: 1500 }), "延長中")
  assert.equal(focusEstimate({ ...session, elapsed_seconds: 1501 }), "延長中")
  assert.equal(focusEstimate({ ...session, status: "paused" }), "一時停止中")
})

test("the timeline merges notes and logs oldest first even with overlapping ids", () => {
  const items = channelTimeline(
    [{ id: "2", created_at: "2026-02-01T10:00:00+09:00" }, { id: "1", created_at: "2026-02-01T00:00:00Z" }],
    [{ id: "1", ended_at: "2026-02-01T00:25:00Z" }],
  )
  assert.deepEqual(items.map(entry => [entry.kind, entry.item.id]), [["memo", "1"], ["log", "1"], ["memo", "2"]])
})

test("a completed session without an intention has no dangling separator", () => {
  assert.equal(focusLogText({ duration_seconds: 1500, intention: "読書" }), "25分集中完了：読書")
  assert.equal(focusLogText({ duration_seconds: 900, intention: null }), "15分集中完了")
})
