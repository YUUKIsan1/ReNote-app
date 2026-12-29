export function withoutTaskCreationNotice(searchParams: URLSearchParams) {
  const params = new URLSearchParams(searchParams.toString())
  params.delete("created")
  params.delete("status_mismatch")
  return params
}

export function shouldLoadMoreForCreatedTask(options: {
  createdTaskId: string | null
  loading: boolean
  loadingMore: boolean
  nextCursor: string | null
  taskIds: string[]
}): boolean {
  if (!options.createdTaskId || options.loading || options.loadingMore || !options.nextCursor) {
    return false
  }

  return !options.taskIds.includes(options.createdTaskId)
}

export function shouldFetchCreatedTask(options: {
  createdTaskId: string | null
  loading: boolean
  loadingMore: boolean
  nextCursor: string | null
  taskIds: string[]
}): boolean {
  if (!options.createdTaskId || options.loading || options.loadingMore || options.nextCursor) {
    return false
  }

  return !options.taskIds.includes(options.createdTaskId)
}

export function mergeCreatedTask<T extends { id: string; project_id?: string | null }>(
  tasks: T[],
  created: T,
  projectId?: string,
): T[] {
  if (tasks.some((task) => task.id === created.id)) return tasks
  if (projectId && created.project_id && created.project_id !== projectId) return tasks
  return [created, ...tasks]
}
