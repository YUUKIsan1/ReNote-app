import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  loadConnectedGoogleCalendarEvents,
  mergeGoogleCalendarItems,
  withoutGoogleCalendarItems,
} from "./events.ts"
import type { CalendarEventItem } from "../../types/calendar.ts"
import type { GoogleCalendarEvent } from "../../types/google-calendar.ts"

function calendarItem(
  overrides: Partial<CalendarEventItem> & Pick<CalendarEventItem, "id" | "source">,
): CalendarEventItem {
  return {
    title: overrides.title ?? overrides.id,
    description: "",
    start_at: "2026-09-22T01:00:00+09:00",
    end_at: "2026-09-22T02:00:00+09:00",
    calendar_list_id: null,
    calendar_list_name: "Google",
    color: "sky",
    owner: { id: overrides.id, initials: "G", display_name: "Google" },
    participants: [],
    participant_response_status: null,
    can_edit: false,
    busy_only: false,
    ...overrides,
  }
}

const googleEvent: GoogleCalendarEvent = {
  id: "google:1",
  source: "google_calendar",
  title: "週次",
  description: "",
  start_at: "2026-09-22T01:00:00+09:00",
  end_at: "2026-09-22T02:00:00+09:00",
  calendar_list_id: null,
  calendar_list_name: "Google",
  color: "sky",
  busy_only: false,
  can_edit: false,
}

describe("google calendar event helpers", () => {
  it("skips loading when the calendar is project-scoped", async () => {
    const items = await loadConnectedGoogleCalendarEvents(
      { start_at: "a", end_at: "b" },
      { skip: true },
    )
    assert.deepEqual(items, [])
  })

  it("returns an empty list when Google Calendar is disconnected", async () => {
    const items = await loadConnectedGoogleCalendarEvents(
      { start_at: "a", end_at: "b" },
      {
        fetchConnection: async () => ({
          connected: false,
          google_account_email: null,
          token_expires_at: null,
          scope: null,
          last_sync_error: null,
        }),
        fetchEvents: async () => {
          throw new Error("should not fetch events")
        },
      },
    )
    assert.deepEqual(items, [])
  })

  it("returns connected events", async () => {
    const items = await loadConnectedGoogleCalendarEvents(
      { start_at: "2026-09-01T00:00:00.000Z", end_at: "2026-10-01T00:00:00.000Z" },
      {
        fetchConnection: async () => ({
          connected: true,
          google_account_email: "user@example.com",
          token_expires_at: null,
          scope: null,
          last_sync_error: null,
        }),
        fetchEvents: async () => [googleEvent],
      },
    )
    assert.equal(items.length, 1)
    assert.equal(items[0]?.source, "google_calendar")
    assert.equal(items[0]?.can_edit, false)
    assert.equal(items[0]?.title, "週次")
  })

  it("swallows connection failures so ReNote events still render", async () => {
    const items = await loadConnectedGoogleCalendarEvents(
      { start_at: "a", end_at: "b" },
      {
        fetchConnection: async () => {
          throw new Error("down")
        },
        fetchEvents: async () => [googleEvent],
      },
    )
    assert.deepEqual(items, [])
  })

  it("times out Google events without aborting the connection GET", async () => {
    let connectionAborted = false
    const items = await loadConnectedGoogleCalendarEvents(
      { start_at: "a", end_at: "b" },
      {
        timeoutMs: 20,
        fetchConnection: (signal) => {
          signal?.addEventListener("abort", () => {
            connectionAborted = true
          })
          return Promise.resolve({
            connected: true,
            google_account_email: "user@example.com",
            token_expires_at: null,
          scope: null,
            last_sync_error: null,
          })
        },
        fetchEvents: (_startAt, _endAt, signal) =>
          new Promise((_, reject) => {
            signal?.addEventListener("abort", () => {
              reject(new Error("aborted"))
            })
          }),
      },
    )
    assert.equal(connectionAborted, false)
    assert.deepEqual(items, [])
  })

  it("skips events when the caller unmounts after connection", async () => {
    const controller = new AbortController()
    let fetchedEvents = false
    const itemsPromise = loadConnectedGoogleCalendarEvents(
      { start_at: "a", end_at: "b" },
      {
        signal: controller.signal,
        fetchConnection: async () => {
          controller.abort()
          return {
            connected: true,
            google_account_email: "user@example.com",
            token_expires_at: null,
          scope: null,
            last_sync_error: null,
          }
        },
        fetchEvents: async () => {
          fetchedEvents = true
          return [googleEvent]
        },
      },
    )
    assert.deepEqual(await itemsPromise, [])
    assert.equal(fetchedEvents, false)
  })

  it("replaces previous Google items without dropping ReNote events", () => {
    const current = [
      calendarItem({ id: "renote:1", source: "calendar", title: "作業" }),
      calendarItem({ id: "google:old", source: "google_calendar", title: "旧" }),
    ]
    const next = [calendarItem({ id: "google:new", source: "google_calendar", title: "新" })]
    const merged = mergeGoogleCalendarItems(current, next)
    assert.deepEqual(
      merged.map((event) => event.id),
      ["renote:1", "google:new"],
    )
    assert.deepEqual(
      withoutGoogleCalendarItems(merged).map((event) => event.id),
      ["renote:1"],
    )
  })

  it("drops Google items already written back from a ReNote event", () => {
    const current = [
      calendarItem({
        id: "renote:1",
        source: "calendar",
        title: "作業",
        google_event_id: "abc123",
      }),
    ]
    const next = [
      calendarItem({ id: "google:abc123", source: "google_calendar", title: "作業" }),
      calendarItem({ id: "google:other", source: "google_calendar", title: "外部" }),
    ]
    const merged = mergeGoogleCalendarItems(current, next)
    assert.deepEqual(
      merged.map((event) => event.id),
      ["renote:1", "google:other"],
    )
  })
})
