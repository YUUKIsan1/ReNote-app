import assert from "node:assert/strict"
import { describe, it } from "node:test"
import type { Task } from "../../types/task"
import {
  rankTodayTasks,
  rankWeekTasks,
  todayTaskHints,
  weekTaskHints,
  completedWeekdayLabel,
  PROJECT_TASK_LIMIT,
  WEEK_TASK_LIMIT,
} from "./today-tasks.ts"

const NOW = new Date(2026, 7, 15, 12)

function localStamp(monthDay: number, hour = 12): string {
  return new Date(2026, 7, monthDay, hour).toISOString()
}

function task(overrides: Partial<Task> & Pick<Task, "id" | "title">): Task {
  return {
    status: "pending",
    delegation_type: "other",
    revision_count: 0,
    board_position: 0,
    time_budget_minutes: 0,
    created_at: "2026-08-10T00:00:00.000Z",
    scheduled_at: null,
    approved_at: null,
    project_id: null,
    project_name: null,
    labels: [],
    source_memo: null,
    ...overrides,
  }
}

describe("rankTodayTasks", () => {
  it("orders scheduled today before chosen, overdue, then in progress", () => {
    const ranked = rankTodayTasks(
      [
        task({ id: "progress", title: "進行中", status: "in_progress", created_at: localStamp(14) }),
        task({ id: "overdue", title: "超過", scheduled_at: localStamp(14) }),
        task({ id: "chosen", title: "選んだ" }),
        task({ id: "today", title: "今日", scheduled_at: localStamp(15, 9) }),
      ],
      ["scheduled_today", "chosen_today", "overdue", "in_progress"],
      ["chosen"],
      NOW,
    )

    assert.deepEqual(
      ranked.map((item) => item.id),
      ["today", "chosen", "overdue", "progress"],
    )
  })

  it("keeps a chosen overdue task behind scheduled today", () => {
    const ranked = rankTodayTasks(
      [
        task({ id: "chosen-overdue", title: "選んだ超過", scheduled_at: localStamp(1) }),
        task({ id: "today", title: "今日", scheduled_at: localStamp(15, 9) }),
      ],
      ["scheduled_today", "chosen_today", "overdue", "in_progress"],
      ["chosen-overdue"],
      NOW,
    )

    assert.deepEqual(
      ranked.map((item) => item.id),
      ["today", "chosen-overdue"],
    )
  })

  it("ignores completed tasks and sources that are turned off", () => {
    const ranked = rankTodayTasks(
      [
        task({ id: "done", title: "完了", status: "approved", scheduled_at: localStamp(15, 9) }),
        task({ id: "today", title: "今日", scheduled_at: localStamp(15, 9) }),
        task({ id: "chosen", title: "選んだ" }),
      ],
      ["scheduled_today"],
      ["chosen"],
      NOW,
    )

    assert.deepEqual(
      ranked.map((item) => item.id),
      ["today"],
    )
  })
})

describe("rankWeekTasks", () => {
  it("includes only incomplete tasks scheduled this week", () => {
    const ranked = rankWeekTasks(
      [
        task({ id: "tue", title: "火", scheduled_at: localStamp(11) }),
        task({ id: "created-only", title: "作成だけ", created_at: localStamp(11) }),
        task({ id: "done", title: "完了", status: "approved", scheduled_at: localStamp(11) }),
        task({ id: "mon", title: "月", scheduled_at: localStamp(10) }),
      ],
      NOW,
    )

    assert.deepEqual(
      ranked.map((item) => item.id),
      ["mon", "tue"],
    )
  })

  it("exposes a week preview limit separate from today", () => {
    assert.equal(WEEK_TASK_LIMIT, 7)
    assert.equal(PROJECT_TASK_LIMIT, 5)
  })
})

describe("task hints", () => {
  it("labels budget as 目安, not remaining time", () => {
    const item = task({
      id: "hint",
      title: "ヒント",
      scheduled_at: localStamp(15, 9),
      time_budget_minutes: 30,
      status: "in_progress",
      project_name: "ReNote",
    })

    assert.deepEqual(todayTaskHints(item, NOW), ["今日", "目安30分", "進行中"])
    assert.deepEqual(weekTaskHints(item, NOW), ["今日", "ReNote", "目安30分"])
  })
})

describe("completedWeekdayLabel", () => {
  it("uses 今日, weekday in the current week, and a date outside it", () => {
    assert.equal(completedWeekdayLabel(localStamp(15, 9), NOW), "今日")
    assert.equal(completedWeekdayLabel(localStamp(14, 9), NOW), "金")
    assert.equal(completedWeekdayLabel(localStamp(1, 9), NOW), "8/1")
  })
})
