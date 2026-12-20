import assert from "node:assert/strict";
import test from "node:test";
import { encryptIntegrationToken } from "../src/integration-token-codec.ts";
import { writebackGoogleCalendarEvent } from "../src/google-calendar-writeback.ts";
import { createCalendarEvent } from "../src/calendar-event-writes.ts";

const SECRET = "test-secret-key-base-with-enough-entropy";
const NOW = Date.parse("2026-09-19T00:00:00.000Z");
const EVENTS_SCOPE = "https://www.googleapis.com/auth/calendar.events";
const EVENT = { id: "9", googleEventId: null, title: "Meet", description: "", startAt: "2026-09-20T01:00:00.000Z", endAt: "2026-09-20T01:30:00.000Z" };
const ENV = { SECRET_KEY_BASE: SECRET };

async function connection(overrides = {}) {
  return {
    access_token_ciphertext: await encryptIntegrationToken("access-token", SECRET),
    refresh_token_ciphertext: await encryptIntegrationToken("refresh-token", SECRET),
    token_expires_at: new Date(NOW + 3_600_000),
    scope: EVENTS_SCOPE,
    ...overrides,
  };
}

function clientWith(rows) {
  const calls = [];
  return { calls, async query(text, values) { calls.push({ text, values }); return { rows: rows.shift() ?? [] }; } };
}

test("creates a Google event and stores the returned id when scope allows", async () => {
  const client = clientWith([[await connection()], []]);
  const fetchCalls = [];
  const result = await writebackGoogleCalendarEvent(client, "7", EVENT, ENV, {
    now: NOW,
    fetcher: async (input, init) => { fetchCalls.push({ url: String(input), init }); return Response.json({ id: "ge-1" }); },
  });
  assert.equal(result, null);
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].init.method, "POST");
  assert.match(fetchCalls[0].url, /calendars\/primary\/events$/);
  assert.equal(fetchCalls[0].init.headers.Authorization, "Bearer access-token");
  const update = client.calls.find(({ text }) => text.startsWith("UPDATE calendar_events SET google_event_id"));
  assert.equal(update.values[0], "ge-1");
  assert.equal(update.values[1], "9");
});

test("patches the existing Google event and recreates it after a 404", async () => {
  const client = clientWith([[await connection()], []]);
  const fetchCalls = [];
  const fetcher = async (input, init) => {
    fetchCalls.push({ url: String(input), init });
    return fetchCalls.length === 1 ? Response.json({}, { status: 404 }) : Response.json({ id: "ge-new" });
  };
  const result = await writebackGoogleCalendarEvent(client, "7", { ...EVENT, googleEventId: "ge-old" }, ENV, { now: NOW, fetcher });
  assert.equal(result, null);
  assert.equal(fetchCalls[0].init.method, "PATCH");
  assert.match(fetchCalls[0].url, /events\/ge-old$/);
  assert.equal(fetchCalls[1].init.method, "POST");
  assert.equal(client.calls.find(({ text }) => text.startsWith("UPDATE calendar_events SET google_event_id")).values[0], "ge-new");
});

test("skips write-back silently when not connected or the scope is read-only", async () => {
  const disconnected = clientWith([[]]);
  const fetcher = async () => { throw new Error("fetch should not be called"); };
  assert.equal(await writebackGoogleCalendarEvent(disconnected, "7", EVENT, ENV, { now: NOW, fetcher }), null);

  const readonly = clientWith([[await connection({ scope: "https://www.googleapis.com/auth/calendar.readonly" })]]);
  assert.equal(await writebackGoogleCalendarEvent(readonly, "7", EVENT, ENV, { now: NOW, fetcher }), null);
});

test("returns the error message and records last_sync_error when the Google call fails", async () => {
  const client = clientWith([[await connection()], []]);
  const result = await writebackGoogleCalendarEvent(client, "7", EVENT, ENV, {
    now: NOW,
    fetcher: async () => Response.json({ error: { message: "quota exceeded" } }, { status: 500 }),
  });
  assert.equal(result, "quota exceeded");
  const update = client.calls.find(({ text }) => text.startsWith("UPDATE google_calendar_connections SET last_sync_error"));
  assert.equal(update.values[0], "quota exceeded");
});

test("createCalendarEvent surfaces google_sync_error while keeping the local save", async () => {
  const input = { calendar_list_id: "2", title: "Meet", start_at: "2026-09-20T10:00:00+09:00", end_at: "2026-09-20T10:30:00+09:00", participant_user_ids: [] };
  const client = clientWith([[], [{ id: 2 }], [{ id: 9 }], [], [await connection()], []]);
  const result = await createCalendarEvent(client, "7", input, ENV,
    { now: NOW, fetcher: async () => Response.json({ id: "ge-9" }) });
  assert.deepEqual(result, { event: { id: "9" } });

  const failing = clientWith([[], [{ id: 2 }], [{ id: 9 }], [], [await connection()], []]);
  const failed = await createCalendarEvent(failing, "7", input, ENV,
    { now: NOW, fetcher: async () => Response.json({ error: { message: "boom" } }, { status: 500 }) });
  assert.equal(failed.event.id, "9");
  assert.equal(failed.google_sync_error, "boom");
});

test("createCalendarEvent skips write-back when the connection scope is read-only", async () => {
  const input = { calendar_list_id: "2", title: "Meet", start_at: "2026-09-20T10:00:00+09:00", end_at: "2026-09-20T10:30:00+09:00", participant_user_ids: [] };
  const client = clientWith([[], [{ id: 2 }], [{ id: 9 }], [], [await connection({ scope: "https://www.googleapis.com/auth/calendar.readonly" })]]);
  const result = await createCalendarEvent(client, "7", input, ENV,
    { now: NOW, fetcher: async () => { throw new Error("fetch should not be called"); } });
  assert.deepEqual(result, { event: { id: "9" } });
});
