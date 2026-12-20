import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  formatOverviewDate,
  isProjectOverviewComplete,
  projectOverviewProgress,
  projectOverviewStatusLabel,
  summarizeProjectTaskCounts,
} from "./overview-summary.ts"

describe("summarizeProjectTaskCounts", () => {
  it("counts remaining and completed from status totals", () => {
    const progress = summarizeProjectTaskCounts({
      pending: 1,
      in_progress: 2,
      approved: 3,
      failed: 0,
    })
    assert.equal(progress.remaining, 3)
    assert.equal(progress.completed, 3)
    assert.equal(progress.in_progress, 2)
  })
})

describe("projectOverviewProgress", () => {
  it("returns 0% when there are no tasks", () => {
    assert.deepEqual(projectOverviewProgress(summarizeProjectTaskCounts({})), {
      completed: 0,
      percent: 0,
      total: 0,
    })
  })

  it("rounds completed percentage", () => {
    assert.equal(
      projectOverviewProgress(summarizeProjectTaskCounts({ approved: 1, pending: 2 })).percent,
      33,
    )
  })
})

describe("projectOverviewStatusLabel", () => {
  it("stays in progress when the project is empty", () => {
    assert.equal(projectOverviewStatusLabel(summarizeProjectTaskCounts({})), "進行中")
    assert.equal(isProjectOverviewComplete(summarizeProjectTaskCounts({})), false)
  })

  it("marks complete only when every task is approved", () => {
    assert.equal(
      projectOverviewStatusLabel(summarizeProjectTaskCounts({ approved: 2 })),
      "完了",
    )
    assert.equal(
      projectOverviewStatusLabel(summarizeProjectTaskCounts({ approved: 1, pending: 1 })),
      "進行中",
    )
  })
})

describe("formatOverviewDate", () => {
  it("formats a stable calendar date", () => {
    assert.equal(formatOverviewDate("2024-08-17T00:00:00Z").length, 10)
    assert.match(formatOverviewDate("2024-08-17T00:00:00Z"), /^\d{4}\/\d{2}\/\d{2}$/)
    assert.equal(formatOverviewDate(null), "—")
  })
})

describe("explicit Project completion with mixed Worker versions", () => {
  const done = summarizeProjectTaskCounts({ approved: 2 })
  const unfinished = summarizeProjectTaskCounts({ pending: 2 })
  it("does not infer completion from approved Tasks when the new field is present", () => {
    assert.equal(projectOverviewStatusLabel(done, null), "進行中")
    assert.equal(isProjectOverviewComplete(done, null), false)
  })
  it("keeps a completed Project complete with unfinished or no Tasks", () => {
    for (const progress of [unfinished, summarizeProjectTaskCounts({})]) {
      assert.equal(projectOverviewStatusLabel(progress, "2026-11-22T10:00:00Z"), "完了")
      assert.equal(isProjectOverviewComplete(progress, "2026-11-22T10:00:00Z"), true)
    }
  })
  it("falls back only for absent completed_at and rejects malformed timestamps", () => {
    assert.equal(projectOverviewStatusLabel(done, undefined), "完了")
    assert.equal(projectOverviewStatusLabel(done, "invalid"), null)
    assert.equal(projectOverviewStatusLabel(null, null), "進行中")
    assert.equal(projectOverviewStatusLabel(null, "2026-11-22T10:00:00Z"), "完了")
    assert.equal(projectOverviewStatusLabel(null), null)
  })
})
