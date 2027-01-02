export type ProjectView = "inbox" | "board"
export type ProjectPrimaryTab = {
  id: "overview" | "work" | "outputs"
  label: "概要" | "タスク" | "ドキュメント"
  href: string
}

export function projectOverviewPath(projectId: string): string {
  return `/projects/${projectId}?view=overview`
}

export function projectPrimaryTabs(projectId: string): ProjectPrimaryTab[] {
  return [
    { id: "overview", label: "概要", href: projectOverviewPath(projectId) },
    { id: "work", label: "タスク", href: `/projects/${projectId}` },
    { id: "outputs", label: "ドキュメント", href: projectDocumentsPath(projectId) },
  ]
}

export function projectCalendarPath(projectId: string): string {
  return `/calendar?${new URLSearchParams({ project_id: projectId }).toString()}`
}

export function parseProjectView(value: string | null | undefined): ProjectView {
  if (value === "board") return value
  return "inbox"
}

export function projectViewPath(projectId: string, view: ProjectView = "inbox"): string {
  if (view === "board") return `/projects/${projectId}?view=board`
  return `/projects/${projectId}`
}

export function projectNewPath(projectId: string, view: ProjectView = "inbox"): string {
  return `/projects/${projectId}/new?view=${view}`
}

export function projectDocumentDetailPath(projectId: string, documentId: string): string {
  return `/documents/${encodeURIComponent(documentId)}?${new URLSearchParams({ project_id: projectId })}`
}

export function projectDocumentsPath(projectId: string, documentId?: string): string {
  const params = new URLSearchParams({ view: "documents" })
  if (documentId) params.set("document", documentId)
  return `/projects/${encodeURIComponent(projectId)}?${params.toString()}`
}
