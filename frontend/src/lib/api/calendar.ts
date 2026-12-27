import { apiFetch } from "@/lib/api/client"
import type { CalendarData, CreateCalendarEventInput, CalendarEventItem, CalendarList } from "@/types/calendar"

export async function fetchCalendar(params: {
  start_at: string
  end_at: string
  project_id?: string
}, signal?: AbortSignal, request = apiFetch): Promise<CalendarData> {
  const query = new URLSearchParams(params)
  return request<CalendarData>(`/api/v1/calendar?${query.toString()}`, {
    cache: "no-store", signal,
  })
}

export async function createCalendarList(input: {
  name: string
  color?: string
  visible?: boolean
}): Promise<CalendarList> {
  const data = await apiFetch<{ list: CalendarList }>("/api/v1/calendar/lists", {
    method: "POST",
    body: JSON.stringify({ calendar_list: input }),
  })

  return data.list
}

export async function updateCalendarList(
  id: string,
  input: { name?: string; color?: string; visible?: boolean },
): Promise<CalendarList> {
  const data = await apiFetch<{ list: CalendarList }>(`/api/v1/calendar/lists/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ calendar_list: input }),
  })

  return data.list
}

export async function deleteCalendarList(id: string): Promise<CalendarList> {
  const data = await apiFetch<{ replacement_list: CalendarList }>(
    `/api/v1/calendar/lists/${id}`,
    { method: "DELETE" },
  )

  return data.replacement_list
}

export interface CalendarEventWriteResult {
  event: { id: string }
  google_sync_error?: string
}

export async function createCalendarEvent(input: CreateCalendarEventInput): Promise<CalendarEventWriteResult> {
  return apiFetch<CalendarEventWriteResult>("/api/v1/calendar/events", {
    method: "POST",
    body: JSON.stringify({ calendar_event: input }),
  })
}

export async function updateCalendarEvent(
  id: string,
  input: CreateCalendarEventInput,
  request = apiFetch,
): Promise<CalendarEventWriteResult> {
  return request<CalendarEventWriteResult>(`/api/v1/calendar/events/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ calendar_event: input }),
  })
}

export async function respondToCalendarEvent(id: string, response_status: "accepted" | "declined", request = apiFetch) {
  return request<{ event: Pick<CalendarEventItem, "id">; response_status: string }>(
    `/api/v1/calendar/events/${id}/respond`,
    { method: "PATCH", body: JSON.stringify({ calendar_event: { response_status } }) },
  )
}

export function chooseCalendarEventSlot(id: string, start_at: string, request = apiFetch) {
  return request<{ event: Pick<CalendarEventItem, "id">; google_sync_error?: string }>(
    `/api/v1/calendar/events/${id}/choose_slot`,
    { method: "POST", body: JSON.stringify({ calendar_event: { start_at } }) },
  )
}

export type CalendarMember = {
  id: string
  username: string
  public_id: string
  role: "owner" | "member"
}

export type CalendarInvitePreview = {
  name: string
  owner_name: string
  already_member: boolean
  full: boolean
}

export function calendarMembers(id: string) {
  return apiFetch<{ members: CalendarMember[] }>(`/api/v1/calendar/lists/${id}/members`, { cache: "no-store" })
}

export function removeCalendarMember(id: string, userId: string) {
  return apiFetch<{ replacement_list?: CalendarList }>(
    `/api/v1/calendar/lists/${id}/members/${userId}`, { method: "DELETE" },
  )
}

export function getCalendarInvite(id: string) {
  return apiFetch<{ invite: { token: string } | null }>(`/api/v1/calendar/lists/${id}/invite`, { cache: "no-store" })
}

export function createCalendarInvite(id: string) {
  return apiFetch<{ invite: { token: string } }>(`/api/v1/calendar/lists/${id}/invite`, { method: "POST" })
}

export function revokeCalendarInvite(id: string) {
  return apiFetch(`/api/v1/calendar/lists/${id}/invite`, { method: "DELETE" })
}

export function previewCalendarInvite(token: string) {
  return apiFetch<CalendarInvitePreview>(`/api/v1/calendar-list-invites/${encodeURIComponent(token)}`, {
    cache: "no-store",
  })
}

export function joinCalendarInvite(token: string) {
  return apiFetch<{ id: string; already_member: boolean }>(
    `/api/v1/calendar-list-invites/${encodeURIComponent(token)}/join`, { method: "POST" },
  )
}

export type CalendarMemo = {
  id: string
  author: { username: string }
  memo_text: string
  created_at: string
  can_edit: boolean
}

export type CalendarMemoTarget = { kind: "lists" | "events"; id: string }

export function fetchCalendarMemos({ kind, id }: CalendarMemoTarget) {
  return kind === "lists"
    ? apiFetch<{ memos: CalendarMemo[] }>(`/api/v1/calendar/lists/${id}/memos`, { cache: "no-store" })
    : apiFetch<{ memos: CalendarMemo[] }>(`/api/v1/calendar/events/${id}/memos`, { cache: "no-store" })
}

export function createCalendarMemo({ kind, id }: CalendarMemoTarget, text: string) {
  const body = JSON.stringify({ memo: { memo_text: text } })
  return kind === "lists"
    ? apiFetch<{ memo: CalendarMemo }>(`/api/v1/calendar/lists/${id}/memos`, { method: "POST", body })
    : apiFetch<{ memo: CalendarMemo }>(`/api/v1/calendar/events/${id}/memos`, { method: "POST", body })
}
