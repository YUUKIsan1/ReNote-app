import assert from "node:assert/strict";
import test from "node:test";
import {
  PRODUCT_EVENTS_RETENTION_DAYS,
  pruneProductEvents,
  scheduleProductEventsRetention,
} from "../src/product-events-retention.ts";

test("scheduleProductEventsRetention fires only on the UTC midnight boundary", () => {
  const waits = [];
  const ctx = { waitUntil(promise) { waits.push(promise); promise.catch(() => {}); } };
  const runner = async () => ({ deleted: 0 });
  const logger = { info() {}, error() {} };
  const env = {};

  // Off-boundary ticks (every 5 min cron) must not run the sweep.
  scheduleProductEventsRetention({ scheduledTime: Date.parse("2026-10-07T00:05:00.000Z") }, env, ctx, runner, logger);
  scheduleProductEventsRetention({ scheduledTime: Date.parse("2026-10-07T12:00:00.000Z") }, env, ctx, runner, logger);
  assert.equal(waits.length, 0);

  // Exactly midnight UTC runs it.
  scheduleProductEventsRetention({ scheduledTime: Date.parse("2026-10-07T00:00:00.000Z") }, env, ctx, runner, logger);
  assert.equal(waits.length, 1);
});

test("scheduleProductEventsRetention logs completion with the deleted count", async () => {
  const waits = [];
  const ctx = { waitUntil(promise) { waits.push(promise); promise.catch(() => {}); } };
  const infos = [];
  const logger = { info(entry) { infos.push(entry); }, error() {} };

  scheduleProductEventsRetention(
    { scheduledTime: Date.parse("2026-10-08T00:00:00.000Z") },
    {},
    ctx,
    async () => ({ deleted: 42 }),
    logger,
  );
  await waits[0];
  assert.deepEqual(infos, [{ event: "product_events_retention.completed", scheduled_at: "2026-10-08T00:00:00.000Z", deleted: 42 }]);
});

test("scheduleProductEventsRetention logs failures without swallowing the rejection", async () => {
  const waits = [];
  const ctx = { waitUntil(promise) { waits.push(promise); promise.catch(() => {}); } };
  const errors = [];
  const logger = { info() {}, error(entry) { errors.push(entry); } };

  scheduleProductEventsRetention(
    { scheduledTime: Date.parse("2026-10-08T00:00:00.000Z") },
    {},
    ctx,
    async () => { throw new Error("db down"); },
    logger,
  );
  await assert.rejects(waits[0]);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].event, "product_events_retention.failed");
});
