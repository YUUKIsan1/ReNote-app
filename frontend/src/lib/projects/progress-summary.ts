import type { ProjectTaskProgress } from "@/types/project"
import type { TaskStatus } from "@/types/task"

export function summarizeProjectTaskStatuses(statuses: TaskStatus[]): ProjectTaskProgress {
  return statuses.reduce<ProjectTaskProgress>(
    (summary, status) => {
      if (status === "approved") {
        summary.completed += 1
        return summary
      }

      summary.remaining += 1

      if (status === "pending") summary.ready += 1
      if (status === "in_progress" || status === "revising") summary.in_progress += 1
      if (status === "failed") summary.blocked += 1
      if (status === "waiting_approval") summary.close_waiting += 1

      return summary
    },
    {
      remaining: 0,
      ready: 0,
      in_progress: 0,
      blocked: 0,
      close_waiting: 0,
      completed: 0,
    },
  )
}
