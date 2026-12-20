import assert from "node:assert/strict";
import test from "node:test";
import { encryptIntegrationToken } from "../src/integration-token-codec.ts";
import {
  GoogleCalendarEventsExternalError,
  GoogleCalendarEventsIntegrationError,
  listGoogleCalendarEvents,
} from "../src/google-calendar-events.ts";

const SECRET = "test-secret-key-base-with-enough-entropy";
const NOW = Date.parse("2026-09-19T00:00:00.000Z");
const range = { startAt: "2026-09-19T00:00:00Z", endAt: "2026-09-20T00:00:00Z" };

async function connection(overrides = {}) {
  return {
    access_token_ciphertext: await encryptIntegrationToken("access-token", SECRET),
    refresh_token_ciphertext: await encryptIntegrationToken("refresh-token", SECRET),
    token_expires_at: new Date(NOW + 3_600_000),
    ...overrides,
  };
}

test("fetches and serializes timed and all-day events without refreshing a valid token", async () => {
  const calls = [];
  const client = { async query(text, values) { calls.push({ text, values }); return { rows: [await connection()] }; } };
  const fetcher = async (input, init) => {
    calls.push({ input: String(input), init });
    return Response.json({ items: [
      { id: "timed", summary: "Meeting", description: "Notes", start: { dateTime: "2026-09-19T10:00:00+09:00" }, end: { dateTime: "2026-09-19T11:00:00+09:00" } },
      { id: "all-day", start: { date: "2026-09-20" }, end: { date: "2026-09-21" } },
      { id: "broken", start: {} },
    ] });
  };
  const payload = await listGoogleCalendarEvents(client, "7", range, { SECRET_KEY_BASE: SECRET }, { now: NOW, fetcher });
  assert.equal(calls.filter(({ input }) => input?.includes("oauth2.googleapis.com/token")).length, 0);
  assert.equal(calls.at(-1).init.headers.Authorization, "Bearer access-token");
  assert.deepEqual(payload.events, [
    { id: "google:timed", source: "google_calendar", title: "Meeting", description: "Notes", start_at: "2026-09-19T10:00:00+09:00", end_at: "2026-09-19T11:00:00+09:00", calendar_list_id: null, calendar_list_name: "Google", color: "sky", busy_only: false, can_edit: false },
    { id: "google:all-day", source: "google_calendar", title: "（無題）", description: "", start_at: "2026-09-20T00:00:00+09:00", end_at: "2026-09-21T00:00:00+09:00", calendar_list_id: null, calendar_list_name: "Google", color: "sky", busy_only: false, can_edit: false },
  ]);
});

test("refreshes a near-expiry token and persists the encrypted replacement", async () => {
  const calls = [];
  const client = { async query(text, values) {
    calls.push({ text, values });
    if (text.startsWith("SELECT")) return { rows: [await connection({ token_expires_at: new Date(NOW + 30_000) })] };
    return { rows: [] };
  } };
  const fetcher = async (input) => String(input).includes("/token")
    ? Response.json({ access_token: "new-access", expires_in: 3600 })
    : Response.json({ items: [] });
  await listGoogleCalendarEvents(client, "7", range, {
    SECRET_KEY_BASE: SECRET, GOOGLE_CALENDAR_CLIENT_ID: "client", GOOGLE_CALENDAR_CLIENT_SECRET: "secret",
  }, { now: NOW, fetcher });
  const update = calls.find(({ text }) => text.startsWith("UPDATE google_calendar_connections"));
  assert.ok(update);
  assert.notEqual(update.values[0], "new-access");
  assert.equal(new Date(update.values[1]).toISOString(), "2026-09-19T01:00:00.000Z");
});

test("records refresh failures and maps invalid ranges or disconnected accounts", async () => {
  const calls = [];
  const client = { async query(text, values) {
    calls.push({ text, values });
    if (text.startsWith("SELECT")) return { rows: [await connection({ token_expires_at: new Date(NOW) })] };
    return { rows: [] };
  } };
  await assert.rejects(listGoogleCalendarEvents(client, "7", range, {
    SECRET_KEY_BASE: SECRET, GOOGLE_CALENDAR_CLIENT_ID: "client", GOOGLE_CALENDAR_CLIENT_SECRET: "secret",
  }, { now: NOW, fetcher: async () => Response.json({ error: "invalid_grant" }, { status: 400 }) }), GoogleCalendarEventsExternalError);
  assert.equal(calls.find(({ text }) => text.startsWith("UPDATE google_calendar_connections SET last_sync_error")).values[0], "invalid_grant");

  await assert.rejects(listGoogleCalendarEvents(client, "7", { startAt: "bad", endAt: range.endAt }, { SECRET_KEY_BASE: SECRET }), GoogleCalendarEventsIntegrationError);
  const disconnected = { async query() { return { rows: [] }; } };
  await assert.rejects(listGoogleCalendarEvents(disconnected, "7", range, { SECRET_KEY_BASE: SECRET }), /未接続/);
});

test("matches Rails ISO range parsing for Tokyo-local datetimes and rejects date-only values", async () => {
  const requested = [];
  const client = { async query() { return { rows: [await connection()] }; } };
  await listGoogleCalendarEvents(client, "7", {
    startAt: "2026-09-19T09:00:00", endAt: "2026-09-19T10:00:00",
  }, { SECRET_KEY_BASE: SECRET }, { now: NOW, fetcher: async (input) => {
    requested.push(new URL(input)); return Response.json({ items: [] });
  } });
  assert.equal(requested[0].searchParams.get("timeMin"), "2026-09-19T00:00:00Z");
  assert.equal(requested[0].searchParams.get("timeMax"), "2026-09-19T01:00:00Z");
  await assert.rejects(
    listGoogleCalendarEvents(client, "7", { startAt: "2026-09-19", endAt: range.endAt }, { SECRET_KEY_BASE: SECRET }),
    GoogleCalendarEventsIntegrationError,
  );
});

test("maps Google API abort timeouts to an external error", async () => {
  const client = { async query() { return { rows: [await connection()] }; } };
  await assert.rejects(listGoogleCalendarEvents(client, "7", range, { SECRET_KEY_BASE: SECRET }, {
    now: NOW,
    fetcher: async (_input, init) => {
      assert.ok(init?.signal);
      throw Object.assign(new Error("aborted"), { name: "TimeoutError" });
    },
  }), /タイムアウト/);
});
