import type { ProjectListItem } from "@/types/project"

export function projectListSummary(input: {
  outcome?: string | null
  description?: string | null
}): string | null {
  const outcome = input.outcome?.trim() ?? ""
  if (outcome) return outcome
  const description = input.description?.trim() ?? ""
  return description || null
}

export function projectListActivityLabel(iso: string, now = new Date()): string | null {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return null

  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const activity = new Date(date.getFullYear(), date.getMonth(), date.getDate())
  const diffDays = Math.round((start.getTime() - activity.getTime()) / 86_400_000)

  if (diffDays <= 0) return "今日"
  if (diffDays === 1) return "昨日"
  if (diffDays < 7) return `${diffDays}日前`

  return new Intl.DateTimeFormat("ja-JP", { month: "numeric", day: "numeric" }).format(date)
}

export function projectDocumentsPath(projectId: string): string {
  return `/documents?${new URLSearchParams({ project_id: projectId }).toString()}`
}

/** Missing/invalid aggregates return null; valid counts use the Project detail definition. */
export function projectListTaskProgress(project: Pick<ProjectListItem, "total_task_count" | "completed_task_count" | "nearest_scheduled_at">) {
  const total = project.total_task_count
  const completed = project.completed_task_count
  if (typeof total !== "number" || typeof completed !== "number" || !Number.isSafeInteger(total) || !Number.isSafeInteger(completed) || total < 0 || completed < 0 || completed > total) {
    return null
  }
  const deadline = project.nearest_scheduled_at
  if (deadline !== null && (typeof deadline !== "string" || !Number.isFinite(Date.parse(deadline)))) return null
  return { completed, remaining: total - completed }
}
