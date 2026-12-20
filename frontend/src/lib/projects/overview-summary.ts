import type { ProjectTaskProgress } from "@/types/project"
import type { TaskStatus } from "@/types/task"

const EMPTY_PROGRESS: ProjectTaskProgress = {
  remaining: 0,
  ready: 0,
  in_progress: 0,
  blocked: 0,
  close_waiting: 0,
  completed: 0,
}

export function summarizeProjectTaskCounts(
  counts: Partial<Record<TaskStatus, number>> | null | undefined,
): ProjectTaskProgress {
  const pending = counts?.pending ?? 0
  const inProgress = counts?.in_progress ?? 0
  const waitingApproval = counts?.waiting_approval ?? 0
  const approved = counts?.approved ?? 0
  const revising = counts?.revising ?? 0
  const failed = counts?.failed ?? 0

  return {
    remaining: pending + inProgress + waitingApproval + revising + failed,
    ready: pending,
    in_progress: inProgress + revising,
    blocked: failed,
    close_waiting: waitingApproval,
    completed: approved,
  }
}

export function projectOverviewProgress(progress: Pick<ProjectTaskProgress, "completed" | "remaining"> = EMPTY_PROGRESS): {
  completed: number
  percent: number
  total: number
} {
  const total = progress.completed + progress.remaining
  return {
    completed: progress.completed,
    percent: total === 0 ? 0 : Math.round((progress.completed / total) * 100),
    total,
  }
}

type TaskProgress = Pick<ProjectTaskProgress, "completed" | "remaining">

/** A usable server capability; missing or malformed state must not enable writes. */
export function hasProjectCompletionState(completedAt: unknown): completedAt is string | null {
  return completedAt === null || (typeof completedAt === "string" && Number.isFinite(Date.parse(completedAt)))
}

export function isProjectOverviewComplete(progress: TaskProgress | null, completedAt?: string | null): boolean {
  if (completedAt !== undefined) return typeof completedAt === "string" && hasProjectCompletionState(completedAt)
  return progress !== null && progress.completed + progress.remaining > 0 && progress.remaining === 0
}

export function projectOverviewStatusLabel(progress: TaskProgress | null, completedAt?: string | null): "進行中" | "完了" | null {
  if (completedAt === undefined ? progress === null : !hasProjectCompletionState(completedAt)) return null
  return isProjectOverviewComplete(progress, completedAt) ? "完了" : "進行中"
}

export function formatOverviewDate(iso: string | null | undefined): string {
  if (!iso) return "—"
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return "—"
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, "0")
  const day = String(date.getDate()).padStart(2, "0")
  return `${year}/${month}/${day}`
}
