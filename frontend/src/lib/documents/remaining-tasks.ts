import type { TaskStatus } from "@/types/task"

/** Ready / Blocked / Close待ち — Document 詳細の残件レーン */
export const DOCUMENT_REMAINING_TASK_STATUSES: readonly TaskStatus[] = [
  "pending",
  "failed",
  "waiting_approval",
]

export const DOCUMENT_REMAINING_TASK_LIST_CAP = 6

const REMAINING_STATUS_SET = new Set<TaskStatus>(DOCUMENT_REMAINING_TASK_STATUSES)

/** Stable display order: Ready → Blocked → Close待ち, then title. */
const STATUS_SORT_ORDER: Record<TaskStatus, number> = {
  pending: 0,
  failed: 1,
  waiting_approval: 2,
  in_progress: 99,
  revising: 99,
  approved: 99,
}

export function isDocumentRemainingTaskStatus(status: TaskStatus): boolean {
  return REMAINING_STATUS_SET.has(status)
}

export function filterDocumentRemainingTasks<T extends { status: TaskStatus; title: string }>(
  tasks: T[],
): T[] {
  return tasks
    .filter((task) => isDocumentRemainingTaskStatus(task.status))
    .slice()
    .sort((a, b) => {
      const byStatus = STATUS_SORT_ORDER[a.status] - STATUS_SORT_ORDER[b.status]
      if (byStatus !== 0) return byStatus
      return a.title.localeCompare(b.title, "ja")
    })
}

export function capDocumentRemainingTasks<T>(
  tasks: T[],
  cap: number = DOCUMENT_REMAINING_TASK_LIST_CAP,
): { visible: T[]; overflowCount: number } {
  const safeCap = Math.max(0, Math.floor(cap))
  if (tasks.length <= safeCap) {
    return { visible: tasks, overflowCount: 0 }
  }
  return {
    visible: tasks.slice(0, safeCap),
    overflowCount: tasks.length - safeCap,
  }
}
