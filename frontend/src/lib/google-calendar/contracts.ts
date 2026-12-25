export const GOOGLE_CALENDAR_CONNECTION_PATH =
  "/api/v1/integrations/google_calendar/connection"
export const GOOGLE_CALENDAR_OAUTH_START_PATH =
  "/api/v1/integrations/google_calendar/oauth/start"
export const GOOGLE_CALENDAR_OAUTH_CALLBACK_PATH =
  "/api/v1/integrations/google_calendar/oauth/callback"
export const GOOGLE_CALENDAR_EVENTS_PATH =
  "/api/v1/integrations/google_calendar/events"

export type GoogleCalendarApiRequest = {
  path: string
  init: RequestInit
}

export function googleCalendarConnectionRequest(): GoogleCalendarApiRequest {
  return {
    path: GOOGLE_CALENDAR_CONNECTION_PATH,
    init: { cache: "no-store" },
  }
}

export function googleCalendarOAuthStartRequest(): GoogleCalendarApiRequest {
  return {
    path: GOOGLE_CALENDAR_OAUTH_START_PATH,
    init: { method: "POST" },
  }
}

export function googleCalendarOAuthCallbackRequest(
  code: string,
  state: string,
): GoogleCalendarApiRequest {
  return {
    path: GOOGLE_CALENDAR_OAUTH_CALLBACK_PATH,
    init: {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ google_calendar_oauth: { code, state } }),
    },
  }
}

export function googleCalendarDisconnectRequest(): GoogleCalendarApiRequest {
  return {
    path: GOOGLE_CALENDAR_CONNECTION_PATH,
    init: { method: "DELETE" },
  }
}

export function googleCalendarEventsRequest(
  startAt: string,
  endAt: string,
): GoogleCalendarApiRequest {
  const query = new URLSearchParams({ start_at: startAt, end_at: endAt })
  return {
    path: `${GOOGLE_CALENDAR_EVENTS_PATH}?${query.toString()}`,
    init: { cache: "no-store" },
  }
}

type PanelConnection = {
  connected: boolean
  google_account_email: string | null
}

export type GoogleCalendarPanelState =
  | { kind: "loading"; statusLabel: "読み込み中..."; actionLabel: null }
  | { kind: "error"; statusLabel: string; actionLabel: "再読み込み" }
  | { kind: "disconnected"; statusLabel: "未接続です。"; actionLabel: "Google と接続" }
  | { kind: "connected"; statusLabel: string; actionLabel: "接続解除" }

export function googleCalendarPanelState(
  connection?: PanelConnection | null,
  error?: string | null,
): GoogleCalendarPanelState {
  if (!connection) {
    if (error) {
      return { kind: "error", statusLabel: error, actionLabel: "再読み込み" }
    }
    return { kind: "loading", statusLabel: "読み込み中...", actionLabel: null }
  }
  if (!connection.connected) {
    return {
      kind: "disconnected",
      statusLabel: "未接続です。",
      actionLabel: "Google と接続",
    }
  }

  return {
    kind: "connected",
    statusLabel: "接続済み",
    actionLabel: "接続解除",
  }
}

export function googleCalendarCallbackNotice(reason: string | string[] | undefined) {
  switch (reason) {
    case "cancelled": return "Google カレンダーの接続をキャンセルしました。"
    case "session": return "ログイン状態を確認できませんでした。もう一度接続してください。"
    case "invalid": return "Google の認証を確認できませんでした。もう一度接続してください。"
    case "failed": return "Google カレンダーの接続を確認できませんでした。未接続の場合はもう一度接続してください。"
    default: return null
  }
}

const GOOGLE_CALENDAR_EVENTS_SCOPE = "https://www.googleapis.com/auth/calendar.events"
export const GOOGLE_CALENDAR_SETTINGS_HREF = "/settings/calendar#google-calendar"
export const GOOGLE_CALENDAR_CHECK_FAILED = "Google カレンダーの接続を確認できませんでした"

export type GoogleCalendarCalendarNotice =
  | { kind: "link"; href: string; label: string }
  | { kind: "retry"; label: string }

type CalendarConnection = {
  connected: boolean
  scope?: string | null
  last_sync_error?: string | null
}

export function googleCalendarHasWriteScope(scope: string | null | undefined) {
  return (scope ?? "").split(/\s+/).includes(GOOGLE_CALENDAR_EVENTS_SCOPE)
}

export function googleCalendarCalendarNotices(
  connection?: CalendarConnection | null,
  error?: string | null,
): GoogleCalendarCalendarNotice[] {
  if (!connection) {
    if (error) return [{ kind: "retry", label: GOOGLE_CALENDAR_CHECK_FAILED }]
    return []
  }
  if (!connection.connected) {
    return [{ kind: "link", href: GOOGLE_CALENDAR_SETTINGS_HREF, label: "Google カレンダーを接続 →" }]
  }

  const notices: GoogleCalendarCalendarNotice[] = []
  if (connection.last_sync_error) {
    notices.push({
      kind: "link",
      href: GOOGLE_CALENDAR_SETTINGS_HREF,
      label: "Google カレンダーの予定を取得できません。再接続してください →",
    })
  }
  if (!googleCalendarHasWriteScope(connection.scope)) {
    notices.push({
      kind: "link",
      href: GOOGLE_CALENDAR_SETTINGS_HREF,
      label: "Google カレンダーへの書き戻しには再接続が必要です →",
    })
  }
  return notices
}

export function calendarUrlAfterNotice(href: string): string | null {
  const url = new URL(href)
  const reasons = url.searchParams.getAll("google_calendar")
  if (
    (url.pathname !== "/calendar" && url.pathname !== "/settings/calendar")
    || reasons.length !== 1
    || !googleCalendarCallbackNotice(reasons[0])
  ) return null
  url.searchParams.delete("google_calendar")
  return url.pathname + url.search + url.hash
}
