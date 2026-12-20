import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  BOT_REQUEST_RETENTION_DAYS,
  pruneBotRequests,
  scheduleBotRequestRetention,
} from "../src/bot-requests-retention.ts";

const sql = readFileSync(new URL("../sql/prune-bot-requests-production.sql", import.meta.url), "utf8");

test("bot request retention is 30 days and runs only at UTC midnight", () => {
  assert.equal(BOT_REQUEST_RETENTION_DAYS, 30);
  const waits = [];
  const ctx = { waitUntil(promise) { waits.push(promise); promise.catch(() => {}); } };
  const runner = async () => ({ installed: true, deleted_requests: 0, deleted_wakeups: 0 });
  const logger = { info() {}, error() {} };

  scheduleBotRequestRetention({ scheduledTime: Date.parse("2026-11-08T00:05:00.000Z") }, {}, ctx, runner, logger);
  scheduleBotRequestRetention({ scheduledTime: Date.parse("2026-11-08T12:00:00.000Z") }, {}, ctx, runner, logger);
  assert.equal(waits.length, 0);

  scheduleBotRequestRetention({ scheduledTime: Date.parse("2026-11-08T00:00:00.000Z") }, {}, ctx, runner, logger);
  assert.equal(waits.length, 1);
});

test("scheduleBotRequestRetention logs only counts, and skips when SQL is not applied", async () => {
  const waits = [];
  const ctx = { waitUntil(promise) { waits.push(promise); promise.catch(() => {}); } };
  const infos = [];
  const logger = { info(entry) { infos.push(entry); }, error() {} };

  scheduleBotRequestRetention(
    { scheduledTime: Date.parse("2026-11-08T00:00:00.000Z") },
    {},
    ctx,
    async () => ({ installed: true, deleted_requests: 2, deleted_wakeups: 1 }),
    logger,
  );
  scheduleBotRequestRetention(
    { scheduledTime: Date.parse("2026-11-09T00:00:00.000Z") },
    {},
    ctx,
    async () => ({ installed: false, deleted_requests: 0, deleted_wakeups: 0 }),
    logger,
  );
  await Promise.all(waits);
  assert.deepEqual(infos, [
    { event: "bot_requests_retention.completed", scheduled_at: "2026-11-08T00:00:00.000Z", deleted_requests: 2, deleted_wakeups: 1 },
    { event: "bot_requests_retention.skipped", scheduled_at: "2026-11-09T00:00:00.000Z", reason: "not_installed" },
  ]);
  assert.equal(JSON.stringify(infos).includes("instruction"), false);
});

test("scheduleBotRequestRetention logs the error type only and still rejects", async () => {
  const waits = [];
  const ctx = { waitUntil(promise) { waits.push(promise); promise.catch(() => {}); } };
  const errors = [];
  const logger = { info() {}, error(entry) { errors.push(entry); } };

  scheduleBotRequestRetention(
    { scheduledTime: Date.parse("2026-11-08T00:00:00.000Z") },
    {},
    ctx,
    async () => { throw new Error("instruction secret-body"); },
    logger,
  );
  await assert.rejects(waits[0]);
  assert.deepEqual(errors, [{
    event: "bot_requests_retention.failed",
    scheduled_at: "2026-11-08T00:00:00.000Z",
    error_type: "Error",
  }]);
});

test("pruneBotRequests refuses to open a pool without the writer connection", async () => {
  await assert.rejects(pruneBotRequests({}, new Date()), /HYPERDRIVE_WRITER/);
});

test("prune SQL deletes through a definer function and does not grant table DELETE", () => {
  assert.match(sql, /SECURITY DEFINER/);
  assert.match(sql, /SET search_path = pg_catalog, public/);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.prune_bot_requests\(timestamptz\) FROM PUBLIC/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.prune_bot_requests\(timestamptz\)/);
  assert.match(sql, /state = 'pending'/);
  assert.doesNotMatch(sql, /GRANT DELETE|GRANT ALL ON public\.bot_requests|DISABLE ROW LEVEL SECURITY/i);
});
