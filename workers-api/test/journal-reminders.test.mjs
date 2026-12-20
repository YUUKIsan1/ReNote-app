import assert from "node:assert/strict";
import test from "node:test";
import { insertJournalReminders, scheduleJournalReminders } from "../src/journal-reminders.ts";
import { base64UrlDecode, base64UrlEncode } from "../src/web-push.ts";

test("journal reminder cron inserts eligible Tokyo-day notifications in one idempotent query", async () => {
  const calls = [];
  const client = {
    async query(text, values) {
      calls.push({ text, values });
      return {
        rowCount: 2,
        rows: [{ user_id: "7" }, { user_id: "9" }],
      };
    },
  };
  const now = new Date("2026-08-12T12:05:00.000Z");

  const { inserted, notifications } = await insertJournalReminders(client, now);

  assert.equal(inserted, 2);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].values, [now]);
  assert.match(calls[0].text, /u\.journal_reminder_enabled = TRUE/);
  assert.match(calls[0].text, /u\.notifications_enabled = TRUE/);
  assert.match(calls[0].text, /AT TIME ZONE 'Asia\/Tokyo'/);
  assert.match(calls[0].text, /journal_reminder_time <= to_char/);
  assert.match(calls[0].text, /NOT EXISTS[\s\S]+FROM journal_entries/);
  assert.match(calls[0].text, /ON CONFLICT DO NOTHING/);
  assert.match(calls[0].text, /RETURNING user_id::text AS user_id/);
  assert.deepEqual(notifications, [
    {
      userId: "7",
      title: "今日の記録を振り返る",
      body: "一行だけでも、今の気づきを残しておきましょう。",
      url: "/journal",
    },
    {
      userId: "9",
      title: "今日の記録を振り返る",
      body: "一行だけでも、今の気づきを残しておきましょう。",
      url: "/journal",
    },
  ]);
});

test("insertJournalReminders builds /journal notifications for RETURNING users only", async () => {
  const client = {
    async query() {
      return { rowCount: 1, rows: [{ user_id: "42" }] };
    },
  };
  const { inserted, notifications } = await insertJournalReminders(
    client,
    new Date("2026-08-12T12:05:00.000Z"),
  );
  assert.equal(inserted, 1);
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].userId, "42");
  assert.equal(notifications[0].url, "/journal");
});

test("deliver path is invoked for newly inserted journal reminder users", async () => {
  const { deliverReminders } = await import("../src/event-reminders.ts");
  const calls = [];
  const keys = await subscriptionKeys();
  const client = {
    async query(text, values) {
      calls.push({ text, values });
      if (/INSERT INTO notifications/.test(text)) {
        return { rowCount: 1, rows: [{ user_id: "7" }] };
      }
      if (/FROM push_subscriptions/.test(text)) {
        return {
          rows: [{ id: "1", user_id: "7", endpoint: "https://fcm.googleapis.com/fcm/send/a", ...keys }],
        };
      }
      return { rows: [] };
    },
  };
  const env = await vapidEnv();
  const sent = [];
  async function fakeFetch(endpoint) {
    sent.push(endpoint);
    return new Response(null, { status: 201 });
  }

  const { inserted, notifications } = await insertJournalReminders(
    client,
    new Date("2026-08-12T12:05:00.000Z"),
  );
  const delivery = await deliverReminders(client, env, notifications, fakeFetch);

  assert.equal(inserted, 1);
  assert.equal(notifications[0].url, "/journal");
  assert.deepEqual(delivery, { delivered: 1, failed: 0 });
  assert.deepEqual(sent, ["https://fcm.googleapis.com/fcm/send/a"]);
  const subsQuery = calls.find((call) => /FROM push_subscriptions/.test(call.text));
  assert.deepEqual(subsQuery.values, [["7"]]);
});

test("scheduled handler uses scheduledTime and keeps the database promise alive", async () => {
  const scheduledTime = Date.parse("2026-08-12T12:05:00.000Z");
  const promises = [];
  const calls = [];
  const logs = [];
  const result = scheduleJournalReminders(
    { scheduledTime },
    { HYPERDRIVE_WRITER: { connectionString: "postgres://example" } },
    { waitUntil(promise) { promises.push(promise); } },
    async (env, now) => {
      calls.push({ env, now });
      return { inserted: 1, delivered: 2, failed: 0 };
    },
    { info(entry) { logs.push(entry); }, error() { assert.fail("unexpected error log"); } },
  );

  assert.equal(result, undefined);
  assert.equal(promises.length, 1);
  await promises[0];
  assert.equal(calls[0].env.HYPERDRIVE_WRITER.connectionString, "postgres://example");
  assert.equal(calls[0].now.toISOString(), "2026-08-12T12:05:00.000Z");
  assert.deepEqual(logs, [{
    event: "journal_reminder_cron.completed",
    scheduled_at: "2026-08-12T12:05:00.000Z",
    inserted: 1,
    delivered: 2,
    failed: 0,
  }]);
});

test("scheduled handler logs a sanitized failure and preserves rejection", async () => {
  const scheduledTime = Date.parse("2026-08-12T12:05:00.000Z");
  const promises = [];
  const logs = [];
  const secret = "postgres://user:password@example.invalid/database";
  const failure = new Error(secret);
  failure.name = secret;

  scheduleJournalReminders(
    { scheduledTime },
    { HYPERDRIVE_WRITER: { connectionString: secret } },
    { waitUntil(promise) { promises.push(promise); } },
    async () => { throw failure; },
    { info() { assert.fail("unexpected success log"); }, error(entry) { logs.push(entry); } },
  );

  await assert.rejects(promises[0], new RegExp(secret.replaceAll("/", "\\/")));
  assert.deepEqual(logs, [{
    event: "journal_reminder_cron.failed",
    scheduled_at: "2026-08-12T12:05:00.000Z",
    error_type: "Error",
  }]);
  assert.doesNotMatch(JSON.stringify(logs), /password/);
});

async function subscriptionKeys() {
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const publicKey = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  return {
    p256dh: base64UrlEncode(publicKey),
    auth: base64UrlEncode(crypto.getRandomValues(new Uint8Array(16))),
  };
}

async function vapidEnv() {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const x = base64UrlDecode(jwk.x);
  const y = base64UrlDecode(jwk.y);
  const publicKey = new Uint8Array(65);
  publicKey[0] = 0x04;
  publicKey.set(x, 1);
  publicKey.set(y, 33);
  return {
    WEB_PUSH_VAPID_PUBLIC_KEY: base64UrlEncode(publicKey),
    WEB_PUSH_VAPID_PRIVATE_KEY: jwk.d,
    WEB_PUSH_VAPID_SUBJECT: "mailto:ops@example.com",
  };
}
