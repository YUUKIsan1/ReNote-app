import type { PoolClient } from "pg";
import { decryptIntegrationToken, encryptIntegrationToken } from "./integration-token-codec.ts";

export const TOKEN_URL = "https://oauth2.googleapis.com/token";
export const EVENTS_URL = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
const GOOGLE_API_TIMEOUT_MS = 8_000;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const ISO_RANGE_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?$/;

export type EventsEnv = {
  SECRET_KEY_BASE?: string;
  GOOGLE_CALENDAR_CLIENT_ID?: string;
  GOOGLE_CALENDAR_CLIENT_SECRET?: string;
};

export type EventsOptions = { now?: number; fetcher?: typeof fetch };

export class GoogleCalendarEventsIntegrationError extends Error {}
export class GoogleCalendarEventsExternalError extends Error {}

function parseRange(value: string | undefined): Date {
  if (!value || !ISO_RANGE_DATE_TIME.test(value)) {
    throw new GoogleCalendarEventsIntegrationError("開始日時と終了日時はISO 8601形式で指定してください");
  }
  const parsed = new Date(/(?:Z|[+-]\d{2}:\d{2})$/.test(value) ? value : `${value}+09:00`);
  if (Number.isNaN(parsed.getTime())) {
    throw new GoogleCalendarEventsIntegrationError("開始日時と終了日時はISO 8601形式で指定してください");
  }
  return parsed;
}

export function required(value: string | undefined): string {
  const normalized = value?.trim();
  if (!normalized) throw new GoogleCalendarEventsIntegrationError("Google Calendar の再認証が必要です");
  return normalized;
}

export async function jsonObject(response: Response): Promise<Record<string, unknown>> {
  try {
    const parsed: unknown = await response.json();
    return parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : {};
  } catch { return {}; }
}

export function externalMessage(payload: Record<string, unknown>, fallback: string): string {
  if (typeof payload.error_description === "string") return payload.error_description;
  if (typeof payload.error === "string") return payload.error;
  if (payload.error && typeof payload.error === "object" && typeof (payload.error as Record<string, unknown>).message === "string") {
    return (payload.error as Record<string, unknown>).message as string;
  }
  return fallback;
}

export async function googleFetch(fetcher: typeof fetch, input: string | URL, init?: RequestInit): Promise<Response> {
  try {
    return await fetcher(input, { ...init, signal: AbortSignal.timeout(GOOGLE_API_TIMEOUT_MS) });
  } catch (error) {
    if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
      throw new GoogleCalendarEventsExternalError("Google Calendar の応答がタイムアウトしました");
    }
    throw error;
  }
}

export async function refreshAccessToken(
  client: Pick<PoolClient, "query">,
  userId: string,
  refreshToken: string,
  env: EventsEnv,
  secretKeyBase: string,
  now: number,
  fetcher: typeof fetch,
): Promise<string> {
  const clientId = required(env.GOOGLE_CALENDAR_CLIENT_ID);
  const clientSecret = required(env.GOOGLE_CALENDAR_CLIENT_SECRET);
  let response: Response;
  try {
    response = await googleFetch(fetcher, TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: "refresh_token" }).toString(),
    });
  } catch (error) {
    if (error instanceof GoogleCalendarEventsExternalError) throw error;
    throw new GoogleCalendarEventsExternalError("refresh failed");
  }
  const payload = await jsonObject(response);
  if (!response.ok || typeof payload.access_token !== "string" || payload.access_token.length === 0) {
    const message = externalMessage(payload, "refresh failed");
    await client.query("UPDATE google_calendar_connections SET last_sync_error = $1, updated_at = NOW() WHERE user_id = $2::bigint", [message, userId]);
    throw new GoogleCalendarEventsExternalError(message);
  }
  const expiresIn = Number(payload.expires_in);
  const expiresAt = Number.isFinite(expiresIn) && expiresIn > 0 ? new Date(now + Math.trunc(expiresIn * 1_000)) : null;
  const encrypted = await encryptIntegrationToken(payload.access_token, secretKeyBase);
  await client.query(`UPDATE google_calendar_connections SET
    access_token_ciphertext = $1, token_expires_at = $2, last_sync_error = NULL, updated_at = NOW()
    WHERE user_id = $3::bigint`, [encrypted, expiresAt, userId]);
  return payload.access_token;
}

function tokyoTime(value: string): string | null {
  if (ISO_DATE.test(value)) return `${value}T00:00:00+09:00`;
  if (!ISO_DATE_TIME.test(value)) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const shifted = new Date(date.getTime() + 9 * 60 * 60 * 1_000).toISOString();
  return `${shifted.slice(0, 19)}+09:00`;
}

function serializeEvent(value: unknown) {
  if (!value || typeof value !== "object") return null;
  const item = value as Record<string, unknown>;
  const start = item.start && typeof item.start === "object" ? item.start as Record<string, unknown> : {};
  const end = item.end && typeof item.end === "object" ? item.end as Record<string, unknown> : {};
  const startRaw = typeof start.dateTime === "string" ? start.dateTime : typeof start.date === "string" ? start.date : "";
  const endRaw = typeof end.dateTime === "string" ? end.dateTime : typeof end.date === "string" ? end.date : "";
  const startAt = tokyoTime(startRaw); const endAt = tokyoTime(endRaw);
  if (!startAt || !endAt) return null;
  const summary = typeof item.summary === "string" && item.summary.trim() ? item.summary : "（無題）";
  return {
    id: `google:${item.id ?? ""}`, source: "google_calendar", title: summary,
    description: typeof item.description === "string" ? item.description : "",
    start_at: startAt, end_at: endAt, calendar_list_id: null, calendar_list_name: "Google",
    color: "sky", busy_only: false, can_edit: false,
  };
}

export async function listGoogleCalendarEvents(
  client: Pick<PoolClient, "query">,
  userId: string,
  range: { startAt?: string; endAt?: string },
  env: EventsEnv,
  options: EventsOptions = {},
) {
  const start = parseRange(range.startAt); const end = parseRange(range.endAt);
  if (end <= start) throw new GoogleCalendarEventsIntegrationError("終了日時は開始日時より後にしてください");
  const secretKeyBase = required(env.SECRET_KEY_BASE);
  const result = await client.query(`SELECT access_token_ciphertext, refresh_token_ciphertext, token_expires_at
    FROM google_calendar_connections WHERE user_id = $1::bigint LIMIT 1`, [userId]);
  const row = result.rows[0];
  if (!row || (!row.access_token_ciphertext && !row.refresh_token_ciphertext)) {
    throw new GoogleCalendarEventsIntegrationError("Google カレンダーが未接続です");
  }
  let accessToken = row.access_token_ciphertext ? await decryptIntegrationToken(row.access_token_ciphertext, secretKeyBase) : "";
  const refreshToken = row.refresh_token_ciphertext ? await decryptIntegrationToken(row.refresh_token_ciphertext, secretKeyBase) : "";
  const now = options.now ?? Date.now();
  const expiresAt = row.token_expires_at ? new Date(row.token_expires_at).getTime() : Number.NaN;
  if (!(accessToken && Number.isFinite(expiresAt) && expiresAt > now + 60_000) && !(accessToken && !refreshToken)) {
    if (!refreshToken) throw new GoogleCalendarEventsIntegrationError("Google Calendar の再認証が必要です");
    accessToken = await refreshAccessToken(client, userId, refreshToken, env, secretKeyBase, now, options.fetcher ?? fetch);
  }

  const url = new URL(EVENTS_URL);
  url.search = new URLSearchParams({
    timeMin: start.toISOString().replace(".000Z", "Z"), timeMax: end.toISOString().replace(".000Z", "Z"),
    singleEvents: "true", orderBy: "startTime", maxResults: "100",
  }).toString();
  let response: Response;
  try { response = await googleFetch(options.fetcher ?? fetch, url, { headers: { Authorization: `Bearer ${accessToken}` } }); }
  catch (error) {
    if (error instanceof GoogleCalendarEventsExternalError) throw error;
    throw new GoogleCalendarEventsExternalError("events fetch failed");
  }
  const payload = await jsonObject(response);
  if (!response.ok) throw new GoogleCalendarEventsExternalError(externalMessage(payload, "events fetch failed"));
  const items = Array.isArray(payload.items) ? payload.items : [];
  return { events: items.map(serializeEvent).filter((event) => event !== null) };
}
