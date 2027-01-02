export const DOCUMENT_CREATE_LABEL = "ドキュメントを作成"

export function documentCreateHref(projectId?: string | null, returnToProject = false) {
  const href = projectId ? `/documents/new?project_id=${encodeURIComponent(projectId)}` : "/documents/new"
  return projectId && returnToProject ? `${href}&return_to=project` : href
}


export function sheetCreateHref(projectId?: string | null, returnToProject = false, openImport = false) {
  const href = documentCreateHref(projectId, returnToProject)
  return `${href}${href.includes("?") ? "&" : "?"}format=sheet${openImport ? "&import=1" : ""}`
}
