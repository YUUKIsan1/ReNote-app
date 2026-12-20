export type ProjectInboxScreen = "error" | "loading" | "ready"

export function visibleInboxMetadata<T>(input: {
  cachedForId: string
  error: string | null
  project: T | null
  requestedProjectId: string
}): { error: string | null; project: T | null } {
  if (input.cachedForId !== input.requestedProjectId) {
    return { error: null, project: null }
  }
  return { error: input.error, project: input.project }
}

export function projectInboxScreen(input: {
  error: string | null
  project: { id: string } | null
}): ProjectInboxScreen {
  if (input.error && !input.project) return "error"
  if (!input.project) return "loading"
  return "ready"
}
