import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  projectDocumentsPath,
  projectListActivityLabel,
  projectListSummary,
  projectListTaskProgress,
} from "./project-list-meta.ts"

import { projectOverviewProgress, projectOverviewStatusLabel } from "./overview-summary.ts"

const NOW = new Date(2026, 8, 20, 12)

describe("projectListSummary", () => {
  it("prefers outcome over description", () => {
    assert.equal(
      projectListSummary({ outcome: "次のリリースを出す", description: "内部メモ" }),
      "次のリリースを出す",
    )
    assert.equal(projectListSummary({ outcome: "  ", description: "内部メモ" }), "内部メモ")
    assert.equal(projectListSummary({ outcome: "", description: "" }), null)
  })
})

describe("projectListActivityLabel", () => {
  it("labels today, yesterday, recent days, and a calendar date", () => {
    assert.equal(projectListActivityLabel(new Date(2026, 8, 20, 8).toISOString(), NOW), "今日")
    assert.equal(projectListActivityLabel(new Date(2026, 8, 19, 22).toISOString(), NOW), "昨日")
    assert.equal(projectListActivityLabel(new Date(2026, 8, 17, 12).toISOString(), NOW), "3日前")
    assert.equal(projectListActivityLabel(new Date(2026, 7, 1, 12).toISOString(), NOW), "8/1")
  })
})

describe("projectDocumentsPath", () => {
  it("keeps Document list scoped to the Project", () => {
    assert.equal(projectDocumentsPath("42"), "/documents?project_id=42")
  })
})

describe("projectListTaskProgress", () => {
  it("rejects missing, nonfinite, negative and contradictory counts instead of inventing completion", () => {
    for (const [total, completed] of [[undefined, undefined], [NaN, 0], [2, Infinity], [-1, 0], [2, -1], [1, 2]]) {
      assert.equal(projectListTaskProgress({ total_task_count: total as number, completed_task_count: completed as number, nearest_scheduled_at: null }), null)
    }
  })
  it("treats missing or invalid deadline aggregates as unavailable, while null is valid", () => {
    for (const date of [undefined, "not-a-date", ""]) {
      assert.equal(projectListTaskProgress({ total_task_count: 2, completed_task_count: 1, nearest_scheduled_at: date }), null)
    }
    assert.deepEqual(projectListTaskProgress({ total_task_count: 2, completed_task_count: 1, nearest_scheduled_at: null }), { completed: 1, remaining: 1 })
  })
  it("uses approved/all counts and the exact overview definition including empty and failed-only Projects", () => {
    for (const [total, completed, status, percent] of [[0, 0, "進行中", 0], [6, 2, "進行中", 33], [1, 0, "進行中", 0], [2, 2, "完了", 100]] as const) {
      const progress = projectListTaskProgress({ total_task_count: total, completed_task_count: completed, nearest_scheduled_at: null })
      assert.ok(progress)
      assert.equal(projectOverviewStatusLabel(progress), status)
      assert.deepEqual(projectOverviewProgress(progress), { total, completed, percent })
    }
  })
})
