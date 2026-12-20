import type { PoolClient } from "pg";
import { decryptIntegrationToken } from "./integration-token-codec.ts";
import {
  EVENTS_URL,
  GoogleCalendarEventsExternalError,
  GoogleCalendarEventsIntegrationError,
  externalMessage,
  googleFetch,
  jsonObject,
  refreshAccessToken,
  required,
} from "./google-calendar-events.ts";
import type { EventsEnv, EventsOptions } from "./google-calendar-events.ts";

const WRITABLE_SCOPE = "https://www.googleapis.com/auth/calendar.events";
const TIME_ZONE = "Asia/Tokyo";

export type WritebackEvent = {
  id: string;
  googleEventId: string | null;
  title: string;
  description: string;
  startAt: string;
  endAt: string;
};

/**
 * Pushes a locally saved calendar event to the user's Google primary calendar.
 * Returns null on success or when write-back does not apply (not connected or
 * the connection's granted scope is read-only); returns an error message when
 * the Google call fails — the local save still wins.
 */
export async function writebackGoogleCalendarEvent(
  client: Pick<PoolClient, "query">,
  userId: string,
  event: WritebackEvent,
  env: EventsEnv,
  options: EventsOptions = {},
): Promise<string | null> {
  try {
    const secretKeyBase = required(env.SECRET_KEY_BASE);
    const result = await client.query(`SELECT access_token_ciphertext, refresh_token_ciphertext, token_expires_at, scope
      FROM google_calendar_connections WHERE user_id = $1::bigint LIMIT 1`, [userId]);
    const row = result.rows[0];
    if (!row || (!row.access_token_ciphertext && !row.refresh_token_ciphertext)) return null;
    if (!String(row.scope ?? "").split(/\s+/).includes(WRITABLE_SCOPE)) return null;

    const fetcher = options.fetcher ?? fetch;
    let accessToken = row.access_token_ciphertext ? await decryptIntegrationToken(row.access_token_ciphertext, secretKeyBase) : "";
    const refreshToken = row.refresh_token_ciphertext ? await decryptIntegrationToken(row.refresh_token_ciphertext, secretKeyBase) : "";
    const now = options.now ?? Date.now();
    const expiresAt = row.token_expires_at ? new Date(row.token_expires_at).getTime() : Number.NaN;
    if (!(accessToken && Number.isFinite(expiresAt) && expiresAt > now + 60_000) && !(accessToken && !refreshToken)) {
      if (!refreshToken) throw new GoogleCalendarEventsIntegrationError("Google Calendar の再認証が必要です");
      accessToken = await refreshAccessToken(client, userId, refreshToken, env, secretKeyBase, now, fetcher);
    }

    const googleEventId = await upsertGoogleEvent(fetcher, accessToken, event);
    if (googleEventId && googleEventId !== event.googleEventId) {
      await client.query("UPDATE calendar_events SET google_event_id = $1 WHERE id = $2::bigint AND user_id = $3::bigint",
        [googleEventId, event.id, userId]);
    }
    return null;
  } catch (error) {
    const message = error instanceof Error ? error.message : "event write-back failed";
    try {
      await client.query("UPDATE google_calendar_connections SET last_sync_error = $1, updated_at = NOW() WHERE user_id = $2::bigint", [message, userId]);
    } catch { /* best-effort */ }
    return message;
  }
}

async function upsertGoogleEvent(fetcher: typeof fetch, accessToken: string, event: WritebackEvent): Promise<string | null> {
  if (event.googleEventId) {
    const response = await googleFetch(fetcher, `${EVENTS_URL}/${encodeURIComponent(event.googleEventId)}`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify(eventPayload(event)),
    });
    if (response.status === 404) return createGoogleEvent(fetcher, accessToken, event);
    const payload = await jsonObject(response);
    if (!response.ok) throw new GoogleCalendarEventsExternalError(externalMessage(payload, "event update failed"));
    return typeof payload.id === "string" ? payload.id : event.googleEventId;
  }
  return createGoogleEvent(fetcher, accessToken, event);
}

async function createGoogleEvent(fetcher: typeof fetch, accessToken: string, event: WritebackEvent): Promise<string | null> {
  const response = await googleFetch(fetcher, EVENTS_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify(eventPayload(event)),
  });
  const payload = await jsonObject(response);
  if (!response.ok) throw new GoogleCalendarEventsExternalError(externalMessage(payload, "event create failed"));
  return typeof payload.id === "string" ? payload.id : null;
}

function eventPayload(event: WritebackEvent) {
  return {
    summary: event.title,
    description: event.description,
    start: { dateTime: new Date(event.startAt).toISOString(), timeZone: TIME_ZONE },
    end: { dateTime: new Date(event.endAt).toISOString(), timeZone: TIME_ZONE },
  };
}
