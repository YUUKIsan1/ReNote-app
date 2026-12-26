import assert from "node:assert/strict";
import test from "node:test";
import { encryptIntegrationToken } from "../src/integration-token-codec.ts";
import { scheduleNotionSync, sweepNotionConnections } from "../src/notion-sync-cron.ts";

const secret = "test-secret-key-base-with-enough-entropy";
const now = new Date("2026-09-25T10:15:00.000Z");

function fakeClient(ciphertext, extra = {}) {
  const queries = [];
  return {
    queries,
    async query(text, values) {
      queries.push({ text, values });
      if (/FROM notion_connections\n/.test(text)) return { rows: [{ user_id: "7" }, { user_id: "9" }] };
      if (text.startsWith("SELECT access_token_ciphertext")) {
        const userId = values[0];
        if (userId === "9") throw new Error("db write failed for user 9");
        return { rows: [{ access_token_ciphertext: ciphertext, database_id: "db", sync_enabled: true }] };
      }
      if (["BEGIN","COMMIT","ROLLBACK"].includes(text) || text.startsWith("SELECT id::text")) return { rows: [] };
      if (text.startsWith("INSERT INTO documents")) return { rows: [{ id: "9" }] };
      if (text.startsWith("UPDATE notion_connections")) return { rows: [] };
      throw new Error(`unexpected SQL: ${text}`);
    },
    ...extra,
  };
}

function fakeFetcher() {
  return async (url, init = {}) => {
    const path = new URL(url).pathname;
    if (path === "/v1/databases/db" && (!init.method || init.method === "GET")) return Response.json({ id: "db" });
    if (path === "/v1/databases/db/query") {
      return Response.json({ results: [{ id: "page-1", last_edited_time: "2026-09-19T01:00:00Z", properties: {} }], has_more: false });
    }
    if (path.includes("/children")) return Response.json({ results: [{ id: "b", type: "paragraph", paragraph: { rich_text: [{ plain_text: "Body" }] } }], has_more: false });
    throw new Error(`unexpected URL: ${url}`);
  };
}

test("sweep enumerates syncable connections and keeps going past a failed connection", async () => {
  const ciphertext = await encryptIntegrationToken("token", secret);
  const client = fakeClient(ciphertext);
  const result = await sweepNotionConnections(client, { SECRET_KEY_BASE: secret }, now, fakeFetcher());

  const select = client.queries.find(({ text }) => /FROM notion_connections\n/.test(text));
  assert.match(select.text, /sync_enabled = TRUE/);
  assert.match(select.text, /access_token_ciphertext IS NOT NULL/);
  assert.match(select.text, /database_id IS NOT NULL/);

  // user 7 synced; user 9's syncNotion threw and was counted as failed without aborting the sweep.
  assert.deepEqual(result, { connections: 2, synced: 1, failed: 1 });
});

test("notion sync cron silently skips ticks outside 15-minute boundaries", async () => {
  const skippedTime = Date.parse("2026-09-25T10:10:00.000Z");
  const logs = [];
  let called = 0;
  const ctx = { waitUntil() { called += 1; } };
  scheduleNotionSync(
    { scheduledTime: skippedTime },
    {},
    ctx,
    async () => { throw new Error("runner must not run off-boundary"); },
    { info(entry) { logs.push(entry); }, error() { assert.fail("unexpected error log"); } },
  );
  assert.equal(called, 0);
  assert.deepEqual(logs, []);
});

test("notion sync cron logs a sanitized completion with counts", async () => {
  const scheduledTime = Date.parse("2026-09-25T10:15:00.000Z");
  const promises = [];
  const logs = [];
  scheduleNotionSync(
    { scheduledTime },
    {},
    { waitUntil(promise) { promises.push(promise); } },
    async () => ({ connections: 2, synced: 1, failed: 1 }),
    { info(entry) { logs.push(entry); }, error() { assert.fail("unexpected error log"); } },
  );
  await promises[0];
  assert.deepEqual(logs, [{
    event: "notion_sync_cron.completed",
    scheduled_at: "2026-09-25T10:15:00.000Z",
    connections: 2,
    synced: 1,
    failed: 1,
  }]);
});

test("notion sync cron logs a sanitized failure and rethrows", async () => {
  const scheduledTime = Date.parse("2026-09-25T10:30:00.000Z");
  const promises = [];
  const logs = [];
  scheduleNotionSync(
    { scheduledTime },
    {},
    { waitUntil(promise) { promises.push(promise); } },
    async () => { throw new Error("db unreachable"); },
    { info() { assert.fail("unexpected info log"); }, error(entry) { logs.push(entry); } },
  );
  await assert.rejects(promises[0], /db unreachable/);
  assert.deepEqual(logs, [{
    event: "notion_sync_cron.failed",
    scheduled_at: "2026-09-25T10:30:00.000Z",
    error_type: "Error",
  }]);
});
