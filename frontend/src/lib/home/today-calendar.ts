const TODAY_CALENDAR_COLLAPSED_KEY = "renote.home.today-calendar-collapsed"

type ToggleStorage = Pick<Storage, "getItem" | "setItem">

export function readTodayCalendarCollapsed(storage: ToggleStorage): boolean {
  try {
    return storage.getItem(TODAY_CALENDAR_COLLAPSED_KEY) === "1"
  } catch {
    return false
  }
}

export function writeTodayCalendarCollapsed(collapsed: boolean, storage: ToggleStorage): void {
  try {
    storage.setItem(TODAY_CALENDAR_COLLAPSED_KEY, collapsed ? "1" : "0")
  } catch {
    // The current session can still keep the toggle in memory.
  }
}
