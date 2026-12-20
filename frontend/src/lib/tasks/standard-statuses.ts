import type { TaskStatus } from "@/types/task"

/** Fallback labels when a Task has no project status_option name (ops lanes). */
export const TASK_STATUS_LABELS: Record<TaskStatus, string> = {
  pending: "Ready",
  in_progress: "進行中",
  failed: "Blocked",
  waiting_approval: "Close待ち",
  revising: "手直し中",
  approved: "完了",
}

/** Select / filter order for ops morning board. */
export const STANDARD_STATUSES: { value: TaskStatus; label: string }[] = [
  { value: "pending", label: TASK_STATUS_LABELS.pending },
  { value: "in_progress", label: TASK_STATUS_LABELS.in_progress },
  { value: "failed", label: TASK_STATUS_LABELS.failed },
  { value: "waiting_approval", label: TASK_STATUS_LABELS.waiting_approval },
  { value: "revising", label: TASK_STATUS_LABELS.revising },
  { value: "approved", label: TASK_STATUS_LABELS.approved },
]
