import assert from "node:assert/strict"
import test from "node:test"
import { summarizeProjectTaskStatuses } from "./progress-summary.ts"

test("summarizes the operational task states without counting completed work as remaining", () => {
  assert.deepEqual(
    summarizeProjectTaskStatuses([
      "pending",
      "in_progress",
      "revising",
      "failed",
      "waiting_approval",
      "approved",
    ]),
    {
      remaining: 5,
      ready: 1,
      in_progress: 2,
      blocked: 1,
      close_waiting: 1,
      completed: 1,
    },
  )
})

test("returns zeroes for an empty project", () => {
  assert.deepEqual(summarizeProjectTaskStatuses([]), {
    remaining: 0,
    ready: 0,
    in_progress: 0,
    blocked: 0,
    close_waiting: 0,
    completed: 0,
  })
})
