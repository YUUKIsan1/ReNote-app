import type { PeopleConnection, Person } from "@/types/people"

export interface CalendarList {
  id: string
  name: string
  color: string
  visible: boolean
  role?: "owner" | "member"
  shared?: boolean
  memos_enabled?: boolean
}

/** Alias for UI copy: calendar_lists are shown as event labels. */
export type CalendarLabel = CalendarList

export type CalendarEventSource = "calendar" | "task" | "busy" | "google_calendar" | "holiday"

export type CalendarParticipantResponseStatus = "needs_action" | "accepted" | "declined"

export interface CalendarParticipant extends Person {
  response_status?: CalendarParticipantResponseStatus
}

export interface CalendarEventItem {
  id: string
  source: CalendarEventSource
  task_id?: string
  title: string
  description: string
  start_at: string
  end_at: string
  calendar_list_id: string | null
  calendar_list_name: string
  color: string
  owner: Person
  participants: CalendarParticipant[]
  participant_response_status: CalendarParticipantResponseStatus | null
  can_edit: boolean
  busy_only: boolean
  memos_enabled?: boolean
  can_manage_registration?: boolean
  google_event_id?: string | null
  meet_candidates?: string[] | null
}

export interface CalendarData {
  lists: CalendarList[]
  events: CalendarEventItem[]
  connections: PeopleConnection[]
}

export interface CreateCalendarEventInput {
  calendar_list_id: string
  title: string
  description?: string
  start_at: string
  end_at: string
  visibility?: "private" | "busy"
  participant_user_ids?: string[]
  meet_candidates?: string[]
}
