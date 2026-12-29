/** Query keys that open a detail popup over the current page. Only one is open at a time. */
export const TASK_POPUP_PARAM = "task"
// `document` already selects the inline reader on the project documents tab.
export const DOCUMENT_POPUP_PARAM = "doc"
// Keep the popup's project separate from a project_id filter on the page underneath.
export const DOCUMENT_POPUP_PROJECT_PARAM = "doc_project"

type PopupParam = typeof TASK_POPUP_PARAM | typeof DOCUMENT_POPUP_PARAM

/** Null for /documents/new, /documents/import and the edit page, which keep their own screens. */
export function documentIdFromUrl(url: URL, origin: string): string | null {
  if (url.origin !== origin) return null
  return url.pathname.match(/^\/documents\/([1-9][0-9]*)\/?$/)?.[1] ?? null
}

export function taskIdFromUrl(url: URL, origin: string): string | null {
  if (url.origin !== origin) return null
  const id = url.pathname.match(/^\/tasks\/([^/]+)$/)?.[1]
  return id ? decodeURIComponent(id) : null
}

export function closePopupHref(href: string): string {
  const url = new URL(href)
  url.searchParams.delete(TASK_POPUP_PARAM)
  url.searchParams.delete(DOCUMENT_POPUP_PARAM)
  url.searchParams.delete(DOCUMENT_POPUP_PROJECT_PARAM)
  return `${url.pathname}${url.search}${url.hash}`
}

export function openPopupHref(href: string, param: PopupParam, id: string, projectId?: string | null): string {
  const url = new URL(closePopupHref(href), href)
  url.searchParams.set(param, id)
  if (param === DOCUMENT_POPUP_PARAM && projectId) url.searchParams.set(DOCUMENT_POPUP_PROJECT_PARAM, projectId)
  return `${url.pathname}${url.search}${url.hash}`
}
