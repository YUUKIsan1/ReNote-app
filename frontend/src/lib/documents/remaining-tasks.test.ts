import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  DOCUMENT_REMAINING_TASK_LIST_CAP,
  DOCUMENT_REMAINING_TASK_STATUSES,
  capDocumentRemainingTasks,
  filterDocumentRemainingTasks,
  isDocumentRemainingTaskStatus,
} from "./remaining-tasks.ts"
import { TASK_STATUS_LABELS } from "../tasks/standard-statuses.ts"
import type { TaskStatus } from "../../types/task.ts"

describe("document remaining tasks helpers", () => {
  it("includes Ready, Blocked, and Close待ち only", () => {
    assert.deepEqual([...DOCUMENT_REMAINING_TASK_STATUSES], [
      "pending",
      "failed",
      "waiting_approval",
    ])
    assert.equal(isDocumentRemainingTaskStatus("pending"), true)
    assert.equal(isDocumentRemainingTaskStatus("failed"), true)
    assert.equal(isDocumentRemainingTaskStatus("waiting_approval"), true)
    assert.equal(isDocumentRemainingTaskStatus("in_progress"), false)
    assert.equal(isDocumentRemainingTaskStatus("revising"), false)
    assert.equal(isDocumentRemainingTaskStatus("approved"), false)
  })

  it("lane labels for included statuses match TASK_STATUS_LABELS", () => {
    for (const status of DOCUMENT_REMAINING_TASK_STATUSES) {
      assert.equal(typeof TASK_STATUS_LABELS[status], "string")
      assert.ok(TASK_STATUS_LABELS[status].length > 0)
    }
    assert.equal(TASK_STATUS_LABELS.pending, "Ready")
    assert.equal(TASK_STATUS_LABELS.failed, "Blocked")
    assert.equal(TASK_STATUS_LABELS.waiting_approval, "Close待ち")
  })

  it("filters incomplete API rows down to remaining lanes and sorts", () => {
    const tasks = [
      { id: "3", title: "zeta", status: "waiting_approval" as TaskStatus },
      { id: "1", title: "beta", status: "pending" as TaskStatus },
      { id: "2", title: "alpha", status: "pending" as TaskStatus },
      { id: "4", title: "gone", status: "approved" as TaskStatus },
      { id: "5", title: "busy", status: "in_progress" as TaskStatus },
      { id: "6", title: "blocked-a", status: "failed" as TaskStatus },
      { id: "7", title: "revise", status: "revising" as TaskStatus },
    ]

    assert.deepEqual(
      filterDocumentRemainingTasks(tasks).map((task) => task.id),
      ["2", "1", "6", "3"],
    )
  })

  it("caps the list and reports overflow", () => {
    const tasks = Array.from({ length: 10 }, (_, index) => ({ id: String(index) }))
    const capped = capDocumentRemainingTasks(tasks, DOCUMENT_REMAINING_TASK_LIST_CAP)
    assert.equal(capped.visible.length, 6)
    assert.equal(capped.overflowCount, 4)

    const short = capDocumentRemainingTasks(tasks.slice(0, 3), 6)
    assert.equal(short.visible.length, 3)
    assert.equal(short.overflowCount, 0)
  })
})
