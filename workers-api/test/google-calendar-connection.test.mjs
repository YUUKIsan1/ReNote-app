import assert from "node:assert/strict";
import test from "node:test";
import { disconnectGoogleCalendarConnection, queryGoogleCalendarConnection } from "../src/google-calendar-connection.ts";

test("Google Calendar connection read returns the disconnected Rails shape without a row", async () => {
  const client = { async query() { return { rows: [] }; } };
  assert.deepEqual(await queryGoogleCalendarConnection(client, "7"), { google_calendar_connection: {
    connected: false, google_account_email: null, token_expires_at: null, scope: null, last_sync_error: null,
  } });
});

test("Google Calendar disconnect clears every Rails connection field atomically", async () => {
  const calls = [];
  const client = { async query(text, values) { calls.push({ text, values }); return { rows: [] }; } };
  const payload = await disconnectGoogleCalendarConnection(client, "7");
  const update = calls.find(({ text }) => text.startsWith("UPDATE google_calendar_connections"));
  assert.deepEqual(update.values, ["7"]);
  for (const column of [
    "access_token_ciphertext", "refresh_token_ciphertext", "token_expires_at",
    "google_account_email", "google_account_id", "scope", "last_sync_error",
  ]) assert.match(update.text, new RegExp(`${column} = NULL`));
  assert.match(update.text, /updated_at = NOW\(\)/);
  assert.match(update.text, /WHERE user_id = \$1::bigint/);
  assert.doesNotMatch(update.text, /RETURNING/);
  assert.equal(calls[0].text, "BEGIN");
  assert.equal(calls.at(-1).text, "COMMIT");
  assert.deepEqual(payload, { google_calendar_connection: {
    connected: false, google_account_email: null, token_expires_at: null, scope: null, last_sync_error: null,
  } });
});

test("Google Calendar disconnect rolls back when the owner update fails", async () => {
  const calls = [];
  const failure = new Error("update failed");
  const client = { async query(text) {
    calls.push(text);
    if (text.startsWith("UPDATE google_calendar_connections")) throw failure;
    return { rows: [] };
  } };
  await assert.rejects(disconnectGoogleCalendarConnection(client, "7"), failure);
  assert.equal(calls[0], "BEGIN");
  assert.match(calls[1], /^UPDATE google_calendar_connections/);
  assert.equal(calls[2], "ROLLBACK");
  assert.equal(calls.length, 3);
});

test("Google Calendar connection read matches Rails token presence without selecting ciphertext", async () => {
  const calls = [];
  const client = { async query(text, values) { calls.push({ text, values }); return { rows: [{
    connected: true, google_account_email: "owner@example.com",
    token_expires_at: new Date("2026-09-19T00:00:00.123Z"), last_sync_error: null, scope: "openid https://www.googleapis.com/auth/calendar.events",
  }] }; } };
  const payload = await queryGoogleCalendarConnection(client, "7");
  assert.deepEqual(payload.google_calendar_connection, {
    connected: true, google_account_email: "owner@example.com",
    token_expires_at: "2026-09-19T00:00:00Z", last_sync_error: null,
    scope: "openid https://www.googleapis.com/auth/calendar.events",
  });
  assert.deepEqual(calls[0].values, ["7"]);
  assert.match(calls[0].text, /NULLIF\(access_token_ciphertext, ''\) IS NOT NULL OR NULLIF\(refresh_token_ciphertext, ''\) IS NOT NULL/);
  assert.doesNotMatch(calls[0].text, /^\s*(?:access_token_ciphertext|refresh_token_ciphertext)\s*(?:,|FROM)/m);
  assert.match(calls[0].text, /WHERE user_id = \$1::bigint/);
});
