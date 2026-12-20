import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { WORKER_PG_POOL_OPTIONS, WORKER_PG_QUERY_TIMEOUT_MS } from "../src/projects.ts";

const STAGING_READ_SMOKE_TIMEOUT_MS = 10_000;

test("Worker pg pools abort hung queries before staging read smoke times out", () => {
  assert.equal(WORKER_PG_QUERY_TIMEOUT_MS, 4_000);
  assert.equal(WORKER_PG_POOL_OPTIONS.query_timeout, WORKER_PG_QUERY_TIMEOUT_MS);
  assert.equal(WORKER_PG_POOL_OPTIONS.connectionTimeoutMillis, 5_000);
  assert.ok(WORKER_PG_QUERY_TIMEOUT_MS < STAGING_READ_SMOKE_TIMEOUT_MS);
  assert.ok(
    WORKER_PG_POOL_OPTIONS.connectionTimeoutMillis + WORKER_PG_QUERY_TIMEOUT_MS
      <= STAGING_READ_SMOKE_TIMEOUT_MS,
  );
});

test("reader, writer, and cron pools share the driver query timeout", async () => {
  const [projects, reminders] = await Promise.all([
    readFile(new URL("../src/projects.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/journal-reminders.ts", import.meta.url), "utf8"),
  ]);
  assert.match(projects, /withProjectReader[\s\S]*?\.\.\.WORKER_PG_POOL_OPTIONS/);
  assert.match(projects, /withProjectWriter[\s\S]*?\.\.\.WORKER_PG_POOL_OPTIONS/);
  assert.match(projects, /withAnonymousProjectReader[\s\S]*?\.\.\.WORKER_PG_POOL_OPTIONS/);
  assert.match(reminders, /\.\.\.WORKER_PG_POOL_OPTIONS/);
  assert.doesNotMatch(projects, /password|postgres:\/\//i);
});
