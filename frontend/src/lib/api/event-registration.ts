import { apiFetch, apiFetchForOwner } from "@/lib/api/client"

export type EventPerson = { display_name: string; username: string }
export type PublicEvent = {
  title: string
  description: string
  start_at: string
  end_at: string
  location: string
  remaining: number | null
  host: EventPerson & { avatar_url: string }
}

export type Seat = {
  registered: boolean
  organizer: boolean
  online_url: string | null
  remaining: number | null
}

export type RegistrationInput = {
  registration_enabled: boolean
  capacity: number | null
  location: string
  online_url: string
}

export type RegistrationSettings = RegistrationInput & {
  public_slug: string | null
  attendees: (EventPerson & { registered_at: string })[]
}


export function fetchRegistrationSettings(id: string) {
  return apiFetch<RegistrationSettings>(`/api/v1/calendar/events/${id}/registration`, { cache: "no-store" })
}

export function saveRegistrationSettings(id: string, input: RegistrationInput) {
  return apiFetch<RegistrationSettings>(`/api/v1/calendar/events/${id}/registration`, {
    method: "PATCH", body: JSON.stringify(input), cache: "no-store",
  })
}

export function fetchSeat(slug: string, viewer: string) {
  return apiFetchForOwner<Seat>(`/api/v1/events/${slug}/registrations`, viewer, { cache: "no-store", referrerPolicy: "no-referrer", method: "GET" })
}

export function registerSeat(slug: string, viewer: string) {
  return apiFetchForOwner<Seat>(`/api/v1/events/${slug}/registrations`, viewer, { cache: "no-store", referrerPolicy: "no-referrer", method: "POST" })
}

export function cancelSeat(slug: string, viewer: string) {
  return apiFetchForOwner<Seat>(`/api/v1/events/${slug}/registrations`, viewer, { cache: "no-store", referrerPolicy: "no-referrer", method: "DELETE" })
}
