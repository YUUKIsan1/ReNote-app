import assert from "node:assert/strict";
import test from "node:test";
import { disconnectNotionConnection, queryNotionConnection } from "../src/notion-connection.ts";

test("Notion connection read returns the disconnected Rails shape without a row", async () => {
  const client = { async query() { return { rows: [] }; } };
  assert.deepEqual(await queryNotionConnection(client, "7"), { notion_connection: {
    connected: false, sync_enabled: false, database_id: null, workspace_id: null,
    workspace_name: null, last_synced_at: null, last_sync_error: null,
  } });
});

test("Notion connection read returns stored sync_enabled without selecting token ciphertext", async () => {
  const calls = [];
  const client = { async query(text, values) { calls.push({ text, values }); return { rows: [{
    connected: true, sync_enabled: true, database_id: null,
    workspace_id: "workspace", workspace_name: "ReNote", last_synced_at: new Date("2026-09-19T00:00:00Z"),
    last_sync_error: null,
  }] }; } };
  const payload = await queryNotionConnection(client, "7");
  assert.equal(payload.notion_connection.connected, true);
  assert.equal(payload.notion_connection.sync_enabled, true);
  assert.equal(payload.notion_connection.last_synced_at, "2026-09-19T00:00:00Z");
  assert.deepEqual(calls[0].values, ["7"]);
  assert.match(calls[0].text, /IS NOT NULL AS connected/);
  assert.doesNotMatch(calls[0].text, /database_id <> '' AND sync_enabled/);
  assert.doesNotMatch(calls[0].text, /SELECT[^]*access_token_ciphertext\s*(?:,|FROM)/);
});

test("Notion disconnect clears the owner connection atomically and preserves last_synced_at", async () => {
  const calls = [];
  const client = { async query(text, values) { calls.push({ text, values }); return { rows: [] }; } };
  const payload = await disconnectNotionConnection(client, "7");
  const update = calls.find(({ text }) => text.startsWith("UPDATE notion_connections"));
  assert.deepEqual(update.values, ["7"]);
  assert.doesNotMatch(update.text, /last_synced_at/);
  assert.equal(calls[0].text, "BEGIN");
  assert.equal(calls.at(-1).text, "COMMIT");
  assert.equal(payload.notion_connection.connected, false);
});
