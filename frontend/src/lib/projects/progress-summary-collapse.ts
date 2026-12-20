const PROGRESS_SUMMARY_COLLAPSED_KEY = "renote.project.progress-summary-collapsed"

type ToggleStorage = Pick<Storage, "getItem" | "setItem">

function storageKey(projectId: string) {
  return `${PROGRESS_SUMMARY_COLLAPSED_KEY}:${projectId}`
}

export function readProgressSummaryCollapsed(projectId: string, storage: ToggleStorage): boolean {
  try {
    return storage.getItem(storageKey(projectId)) === "1"
  } catch {
    return false
  }
}

export function writeProgressSummaryCollapsed(
  projectId: string,
  collapsed: boolean,
  storage: ToggleStorage,
): void {
  try {
    storage.setItem(storageKey(projectId), collapsed ? "1" : "0")
  } catch {
    // The current session can still keep the toggle in memory.
  }
}
