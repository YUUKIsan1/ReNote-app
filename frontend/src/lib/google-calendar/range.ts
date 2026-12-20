/** Inclusive date windows used by the Google Calendar event list. */
export type GoogleCalendarRange = { start_at: string; end_at: string }

function localDate(dateKey: string): Date {
  return new Date(`${dateKey}T00:00:00`)
}

export function googleCalendarDayRange(dateKey: string): GoogleCalendarRange {
  const start = localDate(dateKey)
  const end = new Date(start)
  end.setDate(end.getDate() + 1)
  return { start_at: start.toISOString(), end_at: end.toISOString() }
}

export function googleCalendarWeekRange(dateKey: string): GoogleCalendarRange {
  const center = localDate(dateKey)
  const start = new Date(center)
  start.setDate(start.getDate() - start.getDay())
  const end = new Date(start)
  end.setDate(end.getDate() + 7)
  return { start_at: start.toISOString(), end_at: end.toISOString() }
}

export function googleCalendarMonthRange(dateKey: string): GoogleCalendarRange {
  const center = localDate(dateKey)
  const start = new Date(center.getFullYear(), center.getMonth(), 1)
  const end = new Date(center.getFullYear(), center.getMonth() + 1, 1)
  return { start_at: start.toISOString(), end_at: end.toISOString() }
}

export type GoogleCalendarVisibleView = "day" | "week" | "month" | "year"

export function parseGoogleCalendarVisibleView(view: string): GoogleCalendarVisibleView {
  if (view === "week" || view === "month" || view === "year") return view
  return "day"
}

export function googleCalendarVisibleRange(
  dateKey: string,
  view: string,
): GoogleCalendarRange {
  const visibleView = parseGoogleCalendarVisibleView(view)
  if (visibleView === "week") return googleCalendarWeekRange(dateKey)
  if (visibleView === "month") return googleCalendarMonthRange(dateKey)
  // Google currently returns at most 100 events per request. Keep the year
  // overview bounded to the focused month until API pagination is available.
  if (visibleView === "year") return googleCalendarMonthRange(dateKey)
  return googleCalendarDayRange(dateKey)
}

/**
 * Mobile week strip: the visible range (focused month on mobile, where `view` stays "month")
 * widened to include the week that contains the selected day, so days of the neighbouring
 * month inside that week also get their Google events.
 */
export function googleCalendarMobileVisibleRange(
  dateKey: string,
  view: string,
): GoogleCalendarRange {
  const visible = googleCalendarVisibleRange(dateKey, view)
  const week = googleCalendarWeekRange(dateKey)
  return {
    start_at:
      new Date(week.start_at).getTime() < new Date(visible.start_at).getTime()
        ? week.start_at
        : visible.start_at,
    end_at:
      new Date(week.end_at).getTime() > new Date(visible.end_at).getTime()
        ? week.end_at
        : visible.end_at,
  }
}

/**
 * Picks the Google fetch range for the calendar screen: PC keeps the existing visible range,
 * the mobile week strip (767px and below) widens it to the selected day's week.
 */
export function googleCalendarRangeForViewport(
  dateKey: string,
  view: string,
  isMobileViewport: boolean,
): GoogleCalendarRange {
  return isMobileViewport
    ? googleCalendarMobileVisibleRange(dateKey, view)
    : googleCalendarVisibleRange(dateKey, view)
}
