type TaskPostCreateTarget = {
  id: string
  project_id?: string | null
}

type TaskPostCreateView = "inbox" | "board"

export function taskPostCreatePath(
  task: TaskPostCreateTarget,
  options?: { view?: TaskPostCreateView; statusMismatch?: boolean },
): string {
  const path = task.project_id ? `/projects/${task.project_id}` : "/tasks"
  const params = new URLSearchParams()
  if (task.project_id && options?.view === "board") params.set("view", "board")
  params.set("created", task.id)
  if (options?.statusMismatch) params.set("status_mismatch", task.id)
  return `${path}?${params}`
}
