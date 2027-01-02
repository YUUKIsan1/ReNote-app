import assert from "node:assert/strict";
import test from "node:test";
import { encryptIntegrationToken } from "../src/integration-token-codec.ts";
import { syncNotion } from "../src/notion-sync.ts";

const secret = "test-secret-key-base-with-enough-entropy";

test("sync follows every database cursor and creates non-empty Pages", async () => {
  const ciphertext = await encryptIntegrationToken("token", secret);
  const queries = [];
  const client = { async query(text, values) {
    queries.push({ text, values });
    if (text.startsWith("SELECT access_token_ciphertext")) return { rows: [{ access_token_ciphertext: ciphertext, database_id: "db", sync_enabled: true }] };
    if (["BEGIN","COMMIT","ROLLBACK"].includes(text) || text.startsWith("SELECT id::text")) return { rows: [] };
    if (text.startsWith("INSERT INTO documents")) return { rows: [{ id: "9" }] };
    if (text.startsWith("UPDATE notion_connections")) return { rows: [] };
    throw new Error(`unexpected SQL: ${text}`);
  } };
  const cursors = [];
  const fetcher = async (url, init = {}) => {
    const path = new URL(url).pathname;
    if (path === "/v1/databases/db" && (!init.method || init.method === "GET")) return Response.json({ id: "db" });
    if (path === "/v1/databases/db/query") {
      const body = JSON.parse(init.body);
      cursors.push(body.start_cursor ?? null);
      return Response.json(body.start_cursor
        ? { results: [{ id: "page-2", last_edited_time: "2026-09-19T02:00:00Z", properties: {} }], has_more: false }
        : { results: [{ id: "page-1", last_edited_time: "2026-09-19T01:00:00Z", properties: {} }], has_more: true, next_cursor: "next" });
    }
    if (path.includes("/children")) return Response.json({ results: [{ id: "b", type: "paragraph", paragraph: { rich_text: [{ plain_text: "Body" }] } }], has_more: false });
    throw new Error(`unexpected URL: ${url}`);
  };
  const result = await syncNotion(client, "7", { SECRET_KEY_BASE: secret }, { fetcher, now: new Date("2026-09-19T03:00:00Z") });
  assert.deepEqual(cursors, [null, "next"]);
  assert.deepEqual(result.notion_sync, { synced_count: 2, created_count: 2, updated_count: 0, skipped_count: 0, truncated_count: 0 });
  assert.equal(queries.filter(({ text }) => text.startsWith("INSERT INTO documents")).length, 2);
  assert.ok(queries.some(({ text }) => /last_synced_at = \$1/.test(text)));
});

test("sync skips stale and blank Pages while updating a newer owner Document", async () => {
  const ciphertext = await encryptIntegrationToken("token", secret);
  let selected = 0;
  const client = { async query(text) {
    if (text.startsWith("SELECT access_token_ciphertext")) return { rows: [{ access_token_ciphertext: ciphertext, database_id: "db", sync_enabled: true }] };
    if (text.startsWith("SELECT id::text")) {
      selected += 1;
      return { rows: [{ id: String(selected), updated_at: new Date(selected === 1 ? "2026-09-19T00:00:00Z" : "2026-09-20T00:00:00Z") }] };
    }
    return { rows: [] };
  } };
  const pages = [
    { id: "newer", last_edited_time: "2026-09-19T01:00:00Z", properties: {} },
    { id: "stale", last_edited_time: "2026-09-19T01:00:00Z", properties: {} },
    { id: "blank", last_edited_time: "2026-09-19T01:00:00Z", properties: {} },
  ];
  const fetcher = async (url, init = {}) => {
    const path = new URL(url).pathname;
    if (path === "/v1/databases/db") return Response.json({ id: "db" });
    if (path.endsWith("/query")) return Response.json({ results: pages, has_more: false });
    const pageId = path.split("/").at(-2);
    return Response.json({ results: pageId === "blank" ? [] : [{ type: "paragraph", paragraph: { rich_text: [{ plain_text: "Body" }] } }], has_more: false });
  };
  const result = await syncNotion(client, "7", { SECRET_KEY_BASE: secret }, { fetcher });
  assert.equal(result.notion_sync.updated_count, 1);
  assert.equal(result.notion_sync.skipped_count, 2);
});

test("sync stops fetching pages after the 50-page cap", async () => {
  const ciphertext = await encryptIntegrationToken("token", secret);
  const client = { async query(text) {
    if (text.startsWith("SELECT access_token_ciphertext")) return { rows: [{ access_token_ciphertext: ciphertext, database_id: "db", sync_enabled: true }] };
    if (["BEGIN","COMMIT","ROLLBACK"].includes(text) || text.startsWith("SELECT id::text")) return { rows: [] };
    if (text.startsWith("INSERT INTO documents")) return { rows: [{ id: "9" }] };
    return { rows: [] };
  } };
  const cursors = [];
  let blockCalls = 0;
  const fetcher = async (url, init = {}) => {
    const path = new URL(url).pathname;
    if (path === "/v1/databases/db") return Response.json({ id: "db" });
    if (path.endsWith("/query")) {
      const body = JSON.parse(init.body);
      cursors.push(body.start_cursor ?? null);
      return Response.json({
        results: Array.from({ length: 30 }, (_, index) => ({ id: `page-${index}`, last_edited_time: "2026-09-19T01:00:00Z", properties: {} })),
        has_more: true,
        next_cursor: "next",
      });
    }
    if (path.includes("/children")) {
      blockCalls += 1;
      return Response.json({ results: [{ id: "b", type: "paragraph", paragraph: { rich_text: [{ plain_text: "Body" }] } }], has_more: false });
    }
    throw new Error(`unexpected URL: ${url}`);
  };
  const result = await syncNotion(client, "7", { SECRET_KEY_BASE: secret }, { fetcher });
  assert.equal(result.notion_sync.synced_count, 50);
  assert.equal(blockCalls, 50);
  assert.deepEqual(cursors, [null, "next"]);
});
