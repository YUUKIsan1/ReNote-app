import type { CalendarEventItem } from "@/types/calendar"
import type { GoogleCalendarConnection, GoogleCalendarEvent } from "@/types/google-calendar"

export const GOOGLE_CALENDAR_CHANGED_EVENT = "renote-google-calendar-changed"
export const GOOGLE_CALENDAR_LOAD_TIMEOUT_MS = 8_000
export const GOOGLE_CALENDAR_CONNECTION_WAIT_MS = 25_000

export type GoogleCalendarWindow = {
  start_at: string
  end_at: string
}

export type GoogleCalendarEventLoaders = {
  fetchConnection: (
    signal?: AbortSignal,
  ) => Promise<GoogleCalendarConnection>
  fetchEvents: (
    startAt: string,
    endAt: string,
    signal?: AbortSignal,
  ) => Promise<GoogleCalendarEvent[]>
}

type LoadConnectedGoogleCalendarEventsOptions =
  | { skip: true; signal?: AbortSignal; timeoutMs?: number }
  | ({ skip?: false; signal?: AbortSignal; timeoutMs?: number } & GoogleCalendarEventLoaders)

function timedSignal(timeoutMs: number, parent?: AbortSignal) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const onParentAbort = () => controller.abort()
  parent?.addEventListener("abort", onParentAbort)
  return {
    signal: controller.signal,
    dispose() {
      clearTimeout(timer)
      parent?.removeEventListener("abort", onParentAbort)
    },
  }
}

export async function loadConnectedGoogleCalendarEvents(
  range: GoogleCalendarWindow,
  options: LoadConnectedGoogleCalendarEventsOptions,
): Promise<GoogleCalendarEvent[]> {
  if (options.skip) return []

  try {
    const connection = await options.fetchConnection()
    if (options.signal?.aborted) return []
    if (!connection.connected) return []

    const timed = timedSignal(options.timeoutMs ?? GOOGLE_CALENDAR_LOAD_TIMEOUT_MS, options.signal)
    try {
      return await options.fetchEvents(range.start_at, range.end_at, timed.signal)
    } finally {
      timed.dispose()
    }
  } catch {
    return []
  }
}

export function withoutGoogleCalendarItems(
  events: CalendarEventItem[],
): CalendarEventItem[] {
  return events.filter((event) => event.source !== "google_calendar")
}

export function mergeGoogleCalendarItems(
  events: CalendarEventItem[],
  googleEvents: CalendarEventItem[],
): CalendarEventItem[] {
  const syncedIds = new Set(
    events
      .map((event) => event.google_event_id)
      .filter((id): id is string => Boolean(id))
      .map((id) => `google:${id}`),
  )
  return [
    ...withoutGoogleCalendarItems(events),
    ...googleEvents.filter((item) => !syncedIds.has(item.id)),
  ]
}
