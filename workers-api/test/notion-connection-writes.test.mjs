import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import test from "node:test";
import { decryptIntegrationToken, encryptIntegrationToken } from "../src/integration-token-codec.ts";
import {
  connectNotion, NotionConnectionExternalError, NotionConnectionValidationError, updateNotionConnection,
} from "../src/notion-connection-writes.ts";

const secret = "test-secret-key-base-with-enough-entropy";
const userId = "7";

test("connect validates Notion, normalizes a compact database id, and upserts encrypted credentials", async () => {
  const calls = [];
  const client = { async query(text, values) {
    calls.push({ text, values });
    return { rows: [{ database_id: values[4], sync_enabled: values[5], last_synced_at: null }] };
  } };
  const fetcher = async (url) => {
    if (url.endsWith("/v1/users/me")) return Response.json({ id: "bot-id", name: "ReNote Bot" });
    return Response.json({ id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" });
  };
  const result = await connectNotion(client, userId, {
    access_token: " secret_notion_token ", database_id: "AAAAAAAABBBBCCCCDDDDEEEEEEEEEEEE", sync_enabled: "1",
  }, { SECRET_KEY_BASE: secret }, { fetcher });

  assert.equal(result.notion_connection.connected, true);
  assert.equal(result.notion_connection.database_id, "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");
  assert.equal(result.notion_connection.sync_enabled, true);
  const insert = calls.find(({ text }) => text.startsWith("INSERT INTO notion_connections"));
  assert.equal(await decryptIntegrationToken(insert.values[1], secret), "secret_notion_token");
  assert.equal(insert.values[2], "bot-id");
  assert.equal(insert.values[3], "ReNote Bot");
  assert.equal(insert.values[4], "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");
  assert.doesNotMatch(JSON.stringify(result), /secret_notion_token/);
});

test("connect resolves a page id to its parent database like Rails", async () => {
  const pageId = "11111111-2222-3333-4444-555555555555";
  const databaseId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
  const seen = [];
  const client = { async query(_text, values) { return { rows: [{ database_id: values[4], sync_enabled: false }] }; } };
  const fetcher = async (url) => {
    seen.push(url);
    if (url.endsWith("/v1/users/me")) return Response.json({ id: "bot" });
    if (url.endsWith(`/v1/databases/${pageId}`)) return Response.json({ message: "is a page, not a database" }, { status: 400 });
    if (url.endsWith(`/v1/pages/${pageId}`)) return Response.json({ parent: { type: "database_id", database_id: databaseId } });
    return Response.json({ id: databaseId });
  };
  const result = await connectNotion(client, userId, { access_token: "token", database_id: pageId }, { SECRET_KEY_BASE: secret }, { fetcher });
  assert.equal(result.notion_connection.database_id, databaseId);
  assert.ok(seen.some((url) => url.endsWith(`/v1/databases/${databaseId}`)));
});

test("reconnecting without optional settings preserves the existing database and sync state", async () => {
  const client = { async query(text) {
    assert.match(text, /CASE WHEN \$7 THEN EXCLUDED\.database_id ELSE notion_connections\.database_id END/);
    assert.match(text, /CASE WHEN \$8 THEN EXCLUDED\.sync_enabled ELSE notion_connections\.sync_enabled END/);
    return { rows: [{ database_id: "existing-db", sync_enabled: true, workspace_id: "bot", workspace_name: null }] };
  } };
  const result = await connectNotion(client, userId, { access_token: "new-token" }, { SECRET_KEY_BASE: secret }, {
    fetcher: async () => Response.json({ id: "bot" }),
  });
  assert.equal(result.notion_connection.database_id, "existing-db");
  assert.equal(result.notion_connection.sync_enabled, true);
});

test("update rejects a missing connection and decrypts the stored token only for database validation", async () => {
  const missing = { async query() { return { rows: [] }; } };
  await assert.rejects(
    updateNotionConnection(missing, userId, { sync_enabled: true }, { SECRET_KEY_BASE: secret }),
    (error) => error instanceof NotionConnectionValidationError && error.message === "Notion が未接続です",
  );

  const ciphertext = await encryptIntegrationToken("stored-token", secret);
  const calls = [];
  const client = { async query(text, values) {
    calls.push({ text, values });
    if (text.startsWith("SELECT")) return { rows: [{ access_token_ciphertext: ciphertext, database_id: null, sync_enabled: false, workspace_id: "bot", workspace_name: null, last_synced_at: null, last_sync_error: null }] };
    return { rows: [{ database_id: values[1], sync_enabled: true, workspace_id: "bot", workspace_name: null, last_synced_at: null, last_sync_error: null }] };
  } };
  let authorization;
  const result = await updateNotionConnection(client, userId, { database_id: "", sync_enabled: true }, { SECRET_KEY_BASE: secret }, {
    fetcher: async (_url, init) => { authorization = init.headers.Authorization; return Response.json({}); },
  });
  assert.equal(result.notion_connection.database_id, null);
  assert.equal(result.notion_connection.sync_enabled, true);
  assert.equal(authorization, undefined, "blank database ids do not call Notion");
});

test("connection writes classify invalid input separately from Notion failures", async () => {
  const client = { async query() { return { rows: [] }; } };
  await assert.rejects(connectNotion(client, userId, { access_token: " " }, { SECRET_KEY_BASE: secret }), NotionConnectionValidationError);
  await assert.rejects(connectNotion(client, userId, { access_token: "token" }, { SECRET_KEY_BASE: secret }, {
    fetcher: async () => Response.json({ message: "unauthorized" }, { status: 401 }),
  }), NotionConnectionExternalError);
});

test("Hyperdrive writer rethrows Notion connection domain errors instead of mapping them to 503", async () => {
  const source = await readFile(new URL("../src/projects.ts", import.meta.url), "utf8");
  const start = source.indexOf("export async function withProjectWriter");
  const rest = source.slice(start);
  const next = rest.indexOf("\nexport async function", 1);
  const slice = next === -1 ? rest : rest.slice(0, next);
  assert.match(slice, /NotionConnectionValidationError/);
  assert.match(slice, /NotionConnectionExternalError/);
});
