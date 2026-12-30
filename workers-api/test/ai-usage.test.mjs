import assert from "node:assert/strict";
import test from "node:test";
import { usageWindow, limits, bytes } from "../src/ai-usage.ts";

test("daily usage dates share the Tokyo reset and exactly thirty calendar days", () => {
  assert.deepEqual(usageWindow(Date.parse("2028-02-29T14:59:59.999Z")), {
    day: "2028-02-29",
    since: "2028-01-31",
    reset: "2028-02-29T15:00:00.000Z",
  });
  assert.deepEqual(usageWindow(Date.parse("2028-02-29T15:00:00Z")), {
    day: "2028-03-01",
    since: "2028-02-01",
    reset: "2028-03-01T15:00:00.000Z",
  });
  assert.equal(usageWindow(Date.parse("2026-12-31T15:00:00Z")).since, "2026-12-03");
  assert.equal(bytes("文😀"), 7);
});

test("daily usage limits accept zero, ignore invalid fields and keep seven safe defaults", () => {
  const base = limits({});
  assert.equal(Object.keys(base).length, 7);
  assert.ok(Object.values(base).every((n) => n >= 500));
  for (const invalid of ["", "{", "null", "[]"]) assert.deepEqual(limits({ AI_USAGE_DAILY_LIMITS: invalid }), base);
  const configured = limits({
    AI_USAGE_DAILY_LIMITS: JSON.stringify({ summary: 0, context: 12, parse: -1, embedding: 0.2, other: 4 }),
  });
  assert.deepEqual(configured, { ...base, summary: 0, context: 12 });
});

test("daily usage waits for neither completion writes nor failures, flushing numeric deltas once per request", async () => {
  const { collectUsage, finishUsage, usageWindow } = await import("../src/ai-usage.ts");
  const writes = [],
    scheduled = [];
  const env = { AI_USAGE_ENABLED: "true", HYPERDRIVE_WRITER: { connectionString: "mock" } };
  const ctx = { waitUntil: (p) => scheduled.push(p) };
  const db = async (_env, run) =>
    run({
      query: async (sql, values) => {
        if (sql.includes("UPDATE ai_usage_daily")) {
          writes.push(values);
          throw Error("unavailable");
        }
      },
    });
  assert.equal(collectUsage({ ...env, AI_USAGE_ENABLED: "false" }, ctx, db), undefined);
  const queue = collectUsage(env, ctx, db);
  const day = usageWindow().day;
  await finishUsage(
    {},
    queue.env,
    { counter: { owner: "1", subject: "test", kind: "parse", day }, start: Date.now() - 100 },
    9,
  );
  assert.deepEqual(scheduled, []);
  queue.flush();
  queue.flush();
  await Promise.all(scheduled);
  assert.equal(scheduled.length, 1);
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].slice(0, 4), ["1", day, "parse", 9]);
  assert.ok(writes[0][4] >= 100);
});

test("daily usage overrides apply only to the authenticated owner and valid kinds", () => {
  const env = {
    AI_USAGE_DAILY_LIMITS: JSON.stringify({
      parse: 20,
      request: 8,
      by_user: { 1: { parse: 0, request: -1 }, 2: { request: 30 } },
    }),
  };
  assert.equal(limits(env, "1").parse, 0);
  assert.equal(limits(env, "1").request, 8);
  assert.equal(limits(env, "2").parse, 20);
  assert.equal(limits(env, "2").request, 30);
  assert.deepEqual(limits(env, "3"), limits(env));
});
