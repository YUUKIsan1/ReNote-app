import { apiFetch } from "@/lib/api/client"
import {
  googleCalendarConnectionRequest,
  googleCalendarDisconnectRequest,
  googleCalendarEventsRequest,
  googleCalendarOAuthStartRequest,
} from "@/lib/google-calendar/contracts"
import { shareInflight } from "@/lib/google-calendar/share-inflight"
import type {
  GoogleCalendarConnection,
  GoogleCalendarEvent,
  GoogleCalendarOAuthStart,
} from "@/types/google-calendar"

const connectionInflight = { current: null as Promise<GoogleCalendarConnection> | null }

function withSignal(init: RequestInit, signal?: AbortSignal): RequestInit {
  return signal ? { ...init, signal } : init
}

export async function fetchGoogleCalendarConnection(
  signal?: AbortSignal,
  send = apiFetch,
): Promise<GoogleCalendarConnection> {
  const request = googleCalendarConnectionRequest()
  const data = await send<{ google_calendar_connection: GoogleCalendarConnection }>(
    request.path,
    withSignal(request.init, signal),
  )
  if (!data.google_calendar_connection || typeof data.google_calendar_connection.connected !== "boolean") {
    throw new Error("接続状態を取得できませんでした")
  }
  return data.google_calendar_connection
}

export function fetchGoogleCalendarConnectionShared(): Promise<GoogleCalendarConnection> {
  return shareInflight(connectionInflight, () => fetchGoogleCalendarConnection())
}

export async function startGoogleCalendarOAuth(): Promise<GoogleCalendarOAuthStart> {
  const request = googleCalendarOAuthStartRequest()
  const data = await apiFetch<{ google_calendar_oauth: GoogleCalendarOAuthStart }>(
    request.path,
    request.init,
  )
  return data.google_calendar_oauth
}

export async function disconnectGoogleCalendar(): Promise<void> {
  const request = googleCalendarDisconnectRequest()
  await apiFetch(request.path, request.init)
}

export async function fetchGoogleCalendarEvents(
  startAt: string,
  endAt: string,
  signal?: AbortSignal,
  send = apiFetch,
): Promise<GoogleCalendarEvent[]> {
  const request = googleCalendarEventsRequest(startAt, endAt)
  const data = await send<{ events: GoogleCalendarEvent[] }>(
    request.path,
    withSignal(request.init, signal),
  )
  return data.events ?? []
}
