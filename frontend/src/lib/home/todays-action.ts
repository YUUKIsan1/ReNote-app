const TODAYS_ACTION_COLLAPSED_KEY = "renote.home.todays-action-collapsed"

type ToggleStorage = Pick<Storage, "getItem" | "setItem">

export function readTodaysActionCollapsed(storage: ToggleStorage): boolean {
  try {
    return storage.getItem(TODAYS_ACTION_COLLAPSED_KEY) === "1"
  } catch {
    return false
  }
}

export function writeTodaysActionCollapsed(collapsed: boolean, storage: ToggleStorage): void {
  try {
    storage.setItem(TODAYS_ACTION_COLLAPSED_KEY, collapsed ? "1" : "0")
  } catch {
    // The current session can still keep the toggle in memory.
  }
}
