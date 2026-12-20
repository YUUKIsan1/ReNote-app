import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { encryptIntegrationToken } from "../src/integration-token-codec.ts";
import { NotionPushConflictError, pushNotionDocument } from "../src/notion-document-push.ts";

const secret = "test-secret-key-base-with-enough-entropy";

function clientFor(overrides = {}) {
  const calls = [];
  return { calls, async query(text, values) {
    calls.push({ text, values });
    if (text.startsWith("SELECT nc.access_token_ciphertext")) return { rows: [{
      access_token_ciphertext: await encryptIntegrationToken("token", secret), database_id: "db", sync_enabled: true,
      document_id: "9", title: "Title", excerpt: "Body", external_source: "notion", external_id: "page",
      generated_at: new Date("2026-09-19T00:00:00Z"), updated_at: new Date("2026-09-19T00:00:00Z"),
      ...overrides,
    }] };
    if (text.startsWith("UPDATE documents")) return { rows: [] };
    if (text.startsWith("UPDATE notion_connections")) return { rows: [] };
    throw new Error(`unexpected SQL: ${text}`);
  } };
}

test("push replaces Notion content before persisting the refreshed timestamp", async () => {
  const client = clientFor();
  const requests = [];
  let pageReads = 0;
  const fetcher = async (url, init = {}) => {
    const path = new URL(url).pathname;
    requests.push({ path, method: init.method ?? "GET", body: init.body && JSON.parse(init.body) });
    if (path === "/v1/databases/db") return Response.json({ properties: { Name: { type: "title" } } });
    if (path === "/v1/pages/page" && (!init.method || init.method === "GET")) {
      pageReads += 1;
      return Response.json({ id: "page", last_edited_time: pageReads === 1 ? "2026-09-19T00:00:00Z" : "2026-09-20T01:00:00Z", url: "https://notion.so/page" });
    }
    if (path === "/v1/pages/page") return Response.json({});
    if (path === "/v1/blocks/page/children" && (!init.method || init.method === "GET")) return Response.json({ results: [{ id: "old" }], has_more: false });
    if (path === "/v1/blocks/page/children") return Response.json({});
    if (path === "/v1/blocks/old") return Response.json({});
    throw new Error(`unexpected URL: ${url}`);
  };
  const result = await pushNotionDocument(client, "7", "9", { SECRET_KEY_BASE: secret }, { fetcher, now: new Date("2026-09-20T02:00:00Z") });
  assert.equal(result.notion_push.document_id, "9");
  assert.equal(result.notion_push.pushed_at, "2026-09-20T02:00:00Z");
  assert.equal(requests.some(({ path, method }) => path === "/v1/blocks/old" && method === "PATCH"), true);
  assert.equal(client.calls.at(-1).text.startsWith("UPDATE documents"), true);
});

test("push hides a document outside the authenticated owner boundary", async () => {
  const client = clientFor({ document_id: null });
  await assert.rejects(
    pushNotionDocument(client, "7", "99", { SECRET_KEY_BASE: secret }),
    /Couldn't find Document/,
  );
  assert.equal(client.calls.length, 1);
});

test("writer wrapper preserves push conflicts for the HTTP 409 mapping", () => {
  const source = readFileSync(new URL("../src/projects.ts", import.meta.url), "utf8");
  const start = source.indexOf("export async function withProjectWriter");
  assert.match(source.slice(start), /NotionPushConflictError/);
});

test("push rejects a newer Notion page before making mutations", async () => {
  const client = clientFor();
  const methods = [];
  const fetcher = async (url, init = {}) => {
    methods.push(init.method ?? "GET");
    const path = new URL(url).pathname;
    if (path === "/v1/databases/db") return Response.json({ id: "db" });
    return Response.json({ last_edited_time: "2026-09-20T00:00:00Z" });
  };
  await assert.rejects(pushNotionDocument(client, "7", "9", { SECRET_KEY_BASE: secret }, { fetcher }), NotionPushConflictError);
  assert.deepEqual(methods, ["GET", "GET"]);
  assert.equal(client.calls.some(({ text }) => text.startsWith("UPDATE documents")), false);
});
