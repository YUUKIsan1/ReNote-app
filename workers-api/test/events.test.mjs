import assert from "node:assert/strict";
import test from "node:test";
import { emitProductEvent, insertProductEvents, normalizeEvent, parseAnonymousId, parseEvents, sanitizeProperties } from "../src/events.ts";

const ANON = "2f1cc6e1-8f0b-4db9-929f-511e157fe821";

function clientFor() {
  const calls = [];
  return {
    calls,
    async query(text, values) {
      calls.push({ text, values });
      return { rows: [] };
    },
  };
}

test("parseEvents rejects non-array, empty, and oversized batches", () => {
  assert.equal(parseEvents(null), null);
  assert.equal(parseEvents({}), null);
  assert.equal(parseEvents({ events: "x" }), null);
  assert.equal(parseEvents({ events: [] }), null);
  assert.equal(parseEvents({ events: Array(21).fill({}) }), null);
  assert.deepEqual(parseEvents({ events: [{ event: "task_completed" }] }), [{ event: "task_completed" }]);
});

test("parseAnonymousId only accepts UUID strings", () => {
  assert.equal(parseAnonymousId({ anonymous_id: ANON }), ANON);
  assert.equal(parseAnonymousId({ anonymous_id: "not-a-uuid" }), null);
  assert.equal(parseAnonymousId({}), null);
  assert.equal(parseAnonymousId(null), null);
});

test("normalizeEvent drops unknown events and surfaces", () => {
  assert.equal(normalizeEvent({ event: "unknown_thing", surface: "web" }), null);
  assert.equal(normalizeEvent({ event: "task_completed", surface: "cli" }), null);
  assert.equal(normalizeEvent("task_completed"), null);
});

test("normalizeEvent keeps occurred_at within the skew window and clamps outside it", () => {
  const now = new Date("2026-10-04T12:00:00.000Z");
  const within = normalizeEvent({ event: "task_completed", surface: "web", occurred_at: "2026-10-04T11:58:00.000Z" }, now);
  assert.equal(within.occurredAt, "2026-10-04T11:58:00.000Z");
  const outside = normalizeEvent({ event: "task_completed", surface: "web", occurred_at: "2026-10-03T00:00:00.000Z" }, now);
  assert.equal(outside.occurredAt, now.toISOString());
  const missing = normalizeEvent({ event: "task_completed", surface: "web" }, now);
  assert.equal(missing.occurredAt, now.toISOString());
});

test("sanitizeProperties keeps allowlisted scalar keys and drops content-shaped values", () => {
  const props = sanitizeProperties("task_completed", {
    project_id: 12,
    task_id: "34",
    title: "secret content",
    nested: { a: 1 },
    source: "x".repeat(200),
  });
  assert.deepEqual(props, { project_id: "12", task_id: "34" });
  assert.deepEqual(sanitizeProperties("task_completed", "not-an-object"), {});
});

test("sanitizeProperties enforces the value contract per event and key", () => {
  // id keys only accept serial-bigint digits
  assert.deepEqual(sanitizeProperties("task_completed", { task_id: "9", project_id: "12" }), { task_id: "9", project_id: "12" });
  assert.deepEqual(sanitizeProperties("task_completed", { task_id: "abc", project_id: "12" }), { project_id: "12" });
  assert.deepEqual(sanitizeProperties("task_completed", { task_id: "x".repeat(500) }), {});
  assert.deepEqual(sanitizeProperties("task_completed", { task_id: true }), {});
  assert.deepEqual(sanitizeProperties("resume_brief_shown", { brief_id: "42" }), { brief_id: "42" });
  assert.deepEqual(sanitizeProperties("resume_brief_shown", { brief_id: "7:brief" }), {});
  // card_id is "<project_id>:<kind>" with only the implemented resume kinds
  assert.deepEqual(sanitizeProperties("resume_started", { project_id: "7", card_id: "7:scheduled_task" }), { project_id: "7", card_id: "7:scheduled_task" });
  assert.deepEqual(sanitizeProperties("resume_started", { card_id: "7:remaining" }), { card_id: "7:remaining" });
  assert.deepEqual(sanitizeProperties("resume_started", { card_id: "7:blocked_task" }), {});
  assert.deepEqual(sanitizeProperties("resume_started", { card_id: "taro.yamada:client-secret" }), {});
  assert.deepEqual(sanitizeProperties("resume_started", { card_id: "free text here" }), {});
  // enum keys accept only the catalogued values — slugs outside the enum drop
  assert.deepEqual(sanitizeProperties("document_saved", { save_kind: "content" }), { save_kind: "content" });
  assert.deepEqual(sanitizeProperties("document_saved", { save_kind: "metadata" }), { save_kind: "metadata" });
  assert.deepEqual(sanitizeProperties("document_saved", { save_kind: "private_diary_entry" }), {});
  assert.deepEqual(sanitizeProperties("document_saved", { save_kind: "I wrote this diary entry" }), {});
  assert.deepEqual(sanitizeProperties("plan_limit_viewed", { source: "settings" }), { source: "settings" });
  assert.deepEqual(sanitizeProperties("plan_limit_viewed", { source: "customer_acme_internal" }), {});
  assert.deepEqual(sanitizeProperties("plan_limit_viewed", { source: "Settings Panel" }), {});
  assert.deepEqual(sanitizeProperties("user_registered", { source: "google" }), { source: "google" });
  assert.deepEqual(sanitizeProperties("user_registered", { source: "settings" }), {});
  assert.deepEqual(sanitizeProperties("subscription_started", { plan: "pro" }), { plan: "pro" });
  assert.deepEqual(sanitizeProperties("subscription_started", { plan: "enterprise" }), {});
});

test("insertProductEvents writes one row per valid event and reports the count", async () => {
  const client = clientFor();
  const accepted = await insertProductEvents(client, {
    userId: "7",
    anonymousId: ANON,
    events: [
      { event: "project_revisited", surface: "web", occurred_at: new Date().toISOString(), properties: { project_id: "5" } },
      { event: "bogus", surface: "web" },
      { event: "task_completed", surface: "ios", properties: { task_id: "9" } },
    ],
  });
  assert.equal(accepted, 2);
  assert.equal(client.calls.length, 2);
  assert.match(client.calls[0].text, /INSERT INTO product_events/);
  assert.deepEqual(client.calls[0].values.slice(0, 5), ["7", ANON, "project_revisited", client.calls[0].values[3], "web"]);
  assert.equal(client.calls[0].values[5], JSON.stringify({ project_id: "5" }));
});

test("insertProductEvents falls back to anonymous inserts without a user", async () => {
  const client = clientFor();
  const accepted = await insertProductEvents(client, {
    userId: null,
    anonymousId: "not-a-uuid",
    events: [{ event: "plan_limit_viewed", surface: "web", properties: { source: "settings" } }],
  });
  assert.equal(accepted, 1);
  assert.equal(client.calls[0].values[0], null);
  assert.equal(client.calls[0].values[1], null);
});

test("emitProductEvent inserts a worker-surface event with a bounded latency budget", async () => {
  const client = clientFor();
  await emitProductEvent(client, "7", "task_completed", { task_id: "9" });
  assert.equal(client.calls.length, 1);
  assert.match(client.calls[0].text.text, /INSERT INTO product_events/);
  assert.equal(client.calls[0].text.query_timeout, 800);
  assert.equal(client.calls[0].text.values[0], "7");
  assert.equal(client.calls[0].text.values[1], null);
  assert.equal(client.calls[0].text.values[2], "task_completed");
  assert.equal(client.calls[0].text.values[4], "worker");
  assert.equal(client.calls[0].text.values[5], JSON.stringify({ task_id: "9" }));
});

test("emitProductEvent swallows insert failures so the main write is unaffected", async () => {
  const client = {
    calls: [],
    async query(text, values) {
      this.calls.push({ text, values });
      throw new Error("insert blew up");
    },
  };
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warnings.push(args);
  try {
    await emitProductEvent(client, "7", "task_completed", { task_id: "9" });
  } finally {
    console.warn = originalWarn;
  }
  assert.equal(client.calls.length, 1);
  assert.equal(warnings.length, 1);
});

test("emitProductEvent rejects emit of events outside the catalog", async () => {
  const client = clientFor();
  await emitProductEvent(client, "7", "not_in_catalog", {});
  assert.equal(client.calls.length, 0);
});
