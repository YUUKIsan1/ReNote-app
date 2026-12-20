import assert from "node:assert/strict";
import test from "node:test";
import { deliverReminders, generateEventReminders, scheduleEventReminders } from "../src/event-reminders.ts";
import { base64UrlDecode, base64UrlEncode } from "../src/web-push.ts";

const now = new Date("2026-09-25T10:05:00.000Z");

test("generateEventReminders mirrors the Rails window, marking, and payloads", async () => {
  const calls = [];
  const event = { id: "11", user_id: "7", title: "定例", start_hhmm: "19:10" };
  const task = { id: "21", user_id: "8", title: "提出", due_hhmm: "19:15" };
  const client = {
    async query(text, values) {
      calls.push({ text, values });
      if (/FROM calendar_events/.test(text)) return { rows: [event] };
      if (/FROM users u/.test(text)) return { rows: [{ id: "7" }, { id: "9" }] };
      if (/UPDATE calendar_events/.test(text)) return { rowCount: 1 };
      if (/INSERT INTO notifications/.test(text)) return { rowCount: 1 };
      if (/FROM tasks/.test(text)) return { rows: [task] };
      if (/FROM users WHERE/.test(text)) return { rows: [{ id: "8" }] };
      if (/UPDATE tasks/.test(text)) return { rowCount: 1 };
      return { rows: [] };
    },
  };

  const notifications = await generateEventReminders(client, now);

  const selectEvents = calls.find((call) => /FROM calendar_events/.test(call.text));
  assert.match(selectEvents.text, /e\.start_at >= \$1 AND e\.start_at <= \$2/);
  assert.match(selectEvents.text, /e\.reminder_sent_at IS NULL/);
  assert.match(selectEvents.text, /AT TIME ZONE 'Asia\/Tokyo'/);
  assert.deepEqual(selectEvents.values, [new Date(now.getTime() - 3_600_000), new Date(now.getTime() + 600_000)]);

  const mark = calls.find((call) => /UPDATE calendar_events/.test(call.text));
  assert.match(mark.text, /AND reminder_sent_at IS NULL/);
  const eventInserts = calls.filter((call) => /INSERT INTO notifications/.test(call.text));
  assert.equal(eventInserts.length, 3);
  assert.equal(eventInserts[0].values[0], "7");
  assert.match(eventInserts[0].text, /'event_reminder'/);
  assert.deepEqual(eventInserts[0].values[1], "まもなく予定の時間です");
  assert.deepEqual(eventInserts[0].values[2], "「定例」が 19:10 に始まります");
  assert.deepEqual(JSON.parse(eventInserts[0].values[3]), { label: "カレンダーを見る", href: "/calendar" });

  const selectTasks = calls.find((call) => /FROM tasks/.test(call.text));
  assert.match(selectTasks.text, /t\.status IN \('pending', 'in_progress'\)/);
  assert.match(selectTasks.text, /t\.scheduled_at >= \$1 AND t\.scheduled_at <= \$2/);
  const taskInsert = eventInserts[2];
  assert.match(taskInsert.text, /'task_reminder'/);
  assert.deepEqual(taskInsert.values[1], "タスクの予定時刻になりました");
  assert.deepEqual(taskInsert.values[2], "「提出」が 19:15 に予定されています");

  assert.equal(notifications.length, 3);
  assert.equal(notifications[2].url, "/dashboard");
});

test("generateEventReminders skips when marking loses the race or recipients are empty", async () => {
  const calls = [];
  const client = {
    async query(text) {
      calls.push(text);
      if (/FROM calendar_events/.test(text)) return { rows: [{ id: "11", user_id: "7", title: "x", start_hhmm: "19:10" }] };
      if (/UPDATE calendar_events/.test(text)) return { rowCount: 0 };
      return { rows: [] };
    },
  };
  assert.deepEqual(await generateEventReminders(client, now), []);
  assert.equal(calls.filter((text) => /INSERT INTO notifications/.test(text)).length, 0);

  const noRecipient = {
    async query(text) {
      if (/FROM calendar_events/.test(text)) return { rows: [{ id: "12", user_id: "7", title: "x", start_hhmm: "19:10" }] };
      return { rows: [] };
    },
  };
  assert.deepEqual(await generateEventReminders(noRecipient, now), []);
});

test("deliverReminders batches subscriptions and deletes gone endpoints", async () => {
  const calls = [];
  const keys = await subscriptionKeys();
  const client = {
    async query(text, values) {
      calls.push({ text, values });
      if (/FROM push_subscriptions/.test(text)) {
        return {
          rows: [
            { id: "1", user_id: "7", endpoint: "https://fcm.googleapis.com/fcm/send/a", ...keys },
            { id: "2", user_id: "7", endpoint: "https://fcm.googleapis.com/fcm/send/gone", ...keys },
          ],
        };
      }
      return { rows: [] };
    },
  };
  const env = await vapidEnv();
  const sent = [];
  async function fakeFetch(endpoint) {
    sent.push(endpoint);
    return new Response(null, { status: endpoint.endsWith("/gone") ? 410 : 201 });
  }

  const result = await deliverReminders(client, env, [
    { userId: "7", title: "まもなく予定の時間です", body: "b", url: "/calendar" },
    { userId: "8", title: "t", body: "b", url: "/dashboard" },
  ], fakeFetch);

  assert.deepEqual(result, { delivered: 1, failed: 1 });
  const subsQuery = calls.find((call) => /FROM push_subscriptions/.test(call.text));
  assert.deepEqual(subsQuery.values, [["7", "8"]]);
  const deletion = calls.find((call) => /DELETE FROM push_subscriptions/.test(call.text));
  assert.deepEqual(deletion.values, ["2"]);
});

test("deliverReminders does nothing when VAPID is not configured", async () => {
  const calls = [];
  const client = { async query(text, values) { calls.push({ text, values }); return { rows: [] }; } };
  const result = await deliverReminders(client, {}, [{ userId: "7", title: "t", body: "b", url: "/x" }]);
  assert.deepEqual(result, { delivered: 0, failed: 0 });
  assert.equal(calls.length, 0);
});

test("event reminder cron logs a sanitized completion with counts", async () => {
  const scheduledTime = Date.parse("2026-09-25T10:05:00.000Z");
  const promises = [];
  const logs = [];
  scheduleEventReminders(
    { scheduledTime },
    {},
    { waitUntil(promise) { promises.push(promise); } },
    async () => ({ inserted: 2, delivered: 3, failed: 1 }),
    { info(entry) { logs.push(entry); }, error() { assert.fail("unexpected error log"); } },
  );
  await promises[0];
  assert.deepEqual(logs, [{
    event: "event_reminder_cron.completed",
    scheduled_at: "2026-09-25T10:05:00.000Z",
    inserted: 2,
    delivered: 3,
    failed: 1,
  }]);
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
