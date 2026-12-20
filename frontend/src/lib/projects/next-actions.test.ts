import assert from "node:assert/strict"
import { describe, it } from "node:test"
import type { Task } from "../../types/task"
import { nextTaskForProject, splitNextActions } from "../home/today-tasks.ts"

const NOW = new Date(2026, 7, 16, 12)

function localStamp(monthDay: number, hour = 9): string {
  return new Date(2026, 7, monthDay, hour).toISOString()
}

function task(overrides: Partial<Task> & Pick<Task, "id" | "title">): Task {
  return {
    status: "pending",
    delegation_type: "other",
    revision_count: 0,
    board_position: 0,
    time_budget_minutes: 30,
    created_at: "2026-08-10T00:00:00.000Z",
    scheduled_at: null,
    approved_at: null,
    project_id: "p1",
    project_name: "Onboarding",
    labels: [],
    source_memo: null,
    ...overrides,
  }
}

describe("splitNextActions", () => {
  it("puts scheduled-today and in-progress work in TODAY, the rest in NEXT", () => {
    const grouped = splitNextActions(
      [
        task({ id: "today", title: "今日の作業", scheduled_at: localStamp(16) }),
        task({ id: "later", title: "あとで", scheduled_at: localStamp(20) }),
        task({ id: "now", title: "進行中", status: "in_progress" }),
        task({ id: "done", title: "済", status: "approved", approved_at: localStamp(15) }),
      ],
      NOW,
    )

    assert.deepEqual(
      grouped.today.map((item) => item.id),
      ["today", "now"],
    )
    assert.deepEqual(
      grouped.next.map((item) => item.id),
      ["later"],
    )
    assert.deepEqual(
      grouped.done.map((item) => item.id),
      ["done"],
    )
  })
})

describe("nextTaskForProject", () => {
  it("returns the first TODAY task for that project", () => {
    const next = nextTaskForProject(
      [
        task({ id: "other", title: "別Project", project_id: "p2", scheduled_at: localStamp(16) }),
        task({ id: "mine", title: "次に進めること", scheduled_at: localStamp(16) }),
      ],
      "p1",
      NOW,
    )

    assert.equal(next?.id, "mine")
  })
})
