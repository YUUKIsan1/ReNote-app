import type { CalendarEventItem } from "@/types/calendar"
import type { GoogleCalendarEvent } from "@/types/google-calendar"

export function googleEventToCalendarItem(event: GoogleCalendarEvent): CalendarEventItem {
  return {
    id: event.id,
    source: "google_calendar",
    title: event.title,
    description: event.description,
    start_at: event.start_at,
    end_at: event.end_at,
    calendar_list_id: event.calendar_list_id,
    calendar_list_name: "Google カレンダー",
    color: "sky",
    owner: { id: event.id, initials: "G", display_name: "Google カレンダー" },
    participants: [],
    participant_response_status: null,
    can_edit: false,
    busy_only: event.busy_only,
  }
}
