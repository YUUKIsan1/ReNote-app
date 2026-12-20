export type GoogleCalendarConnection = {
  connected: boolean
  google_account_email: string | null
  token_expires_at: string | null
  scope: string | null
  last_sync_error: string | null
}

export type GoogleCalendarEvent = {
  id: string
  source: "google_calendar"
  title: string
  description: string
  start_at: string
  end_at: string
  calendar_list_id: null
  calendar_list_name: string
  color: string
  busy_only: boolean
  can_edit: boolean
}

export type GoogleCalendarOAuthStart = {
  authorization_url: string
  state: string
}
