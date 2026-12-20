import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import test from "node:test";
import { decryptIntegrationToken } from "../src/integration-token-codec.ts";
import { createNotionOAuthState } from "../src/notion-oauth-state.ts";
import {
  completeNotionOAuth,
  NotionExternalError,
  NotionIntegrationError,
  startNotionOAuth,
} from "../src/notion-oauth.ts";

const SUBJECT = "2f1cc6e1-8f0b-4db9-929f-511e157fe821";
const NOW = Date.parse("2026-09-19T00:00:00.000Z");
const env = {
  SECRET_KEY_BASE: "test-secret-key-base-with-enough-entropy",
  NOTION_CLIENT_ID: "notion-client-id",
  NOTION_CLIENT_SECRET: "notion-client-secret",
  NOTION_OAUTH_REDIRECT_URI: "https://app.example.com/settings/integrations/notion/callback",
};

test("builds the Rails-compatible Notion authorization request", async () => {
  const payload = await startNotionOAuth(SUBJECT, env, { now: NOW, nonce: new Uint8Array(16) });
  const url = new URL(payload.notion_oauth.authorization_url);
  assert.equal(url.origin + url.pathname, "https://api.notion.com/v1/oauth/authorize");
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    client_id: env.NOTION_CLIENT_ID,
    response_type: "code",
    owner: "user",
    redirect_uri: env.NOTION_OAUTH_REDIRECT_URI,
    state: payload.notion_oauth.state,
  });
});

test("exchanges a callback and upserts an encrypted connection without resetting sync settings", async () => {
  const state = await createNotionOAuthState(SUBJECT, env.SECRET_KEY_BASE, { now: NOW, nonce: new Uint8Array(16) });
  const calls = [];
  const client = { async query(text, values) {
    calls.push({ text, values });
    return { rows: [{ database_id: "database-id", sync_enabled: true, last_synced_at: new Date(NOW - 60_000) }] };
  } };
  const requests = [];
  const fetcher = async (input, init) => {
    requests.push({ input: String(input), init });
    return Response.json({
      access_token: "secret_notion_token",
      workspace_id: "workspace-id",
      workspace_name: "Dev Workspace",
    });
  };

  const result = await completeNotionOAuth(
    client, "7", SUBJECT, { code: " oauth-code ", state }, env, { fetcher, now: NOW },
  );
  assert.equal(requests[0].input, "https://api.notion.com/v1/oauth/token");
  assert.equal(requests[0].init.method, "POST");
  assert.equal(requests[0].init.headers.Authorization, "Basic bm90aW9uLWNsaWVudC1pZDpub3Rpb24tY2xpZW50LXNlY3JldA==");
  assert.deepEqual(JSON.parse(requests[0].init.body), {
    grant_type: "authorization_code", code: "oauth-code", redirect_uri: env.NOTION_OAUTH_REDIRECT_URI,
  });
  assert.match(calls[0].text, /^INSERT INTO notion_connections/);
  assert.doesNotMatch(calls[0].text, /database_id\s*=\s*EXCLUDED/);
  assert.equal(calls[0].values[0], "7");
  assert.equal(await decryptIntegrationToken(calls[0].values[1], env.SECRET_KEY_BASE), "secret_notion_token");
  assert.deepEqual(result.notion_connection, {
    connected: true,
    sync_enabled: true,
    database_id: "database-id",
    workspace_id: "workspace-id",
    workspace_name: "Dev Workspace",
    last_synced_at: "2026-09-18T23:59:00Z",
    last_sync_error: null,
  });
});

test("rejects invalid input, missing configuration, and Notion token failures", async () => {
  const client = { async query() { assert.fail("database must not be called"); } };
  await assert.rejects(
    completeNotionOAuth(client, "7", SUBJECT, { code: "", state: "bad" }, env),
    NotionIntegrationError,
  );
  await assert.rejects(startNotionOAuth(SUBJECT, { ...env, NOTION_CLIENT_ID: "" }), NotionIntegrationError);
  const state = await createNotionOAuthState(SUBJECT, env.SECRET_KEY_BASE, { now: NOW });
  await assert.rejects(
    completeNotionOAuth(client, "7", SUBJECT, { code: "code", state }, env, {
      now: NOW,
      fetcher: async () => Response.json({ message: "invalid code" }, { status: 400 }),
    }),
    NotionExternalError,
  );
  await assert.rejects(
    completeNotionOAuth(client, "7", SUBJECT, { code: "code", state }, env, {
      now: NOW,
      fetcher: async () => { throw new Error("network details must stay private"); },
    }),
    (error) => error instanceof NotionExternalError && error.message === "Notion token exchange failed",
  );
  await assert.rejects(
    completeNotionOAuth(client, "7", SUBJECT, { code: "code", state }, env, {
      now: NOW,
      fetcher: async () => Response.json({ workspace_id: "workspace-id" }),
    }),
    /Notion token 応答が不正です: access_token/,
  );
});

test("Hyperdrive writer rethrows Notion OAuth domain errors instead of mapping them to 503", async () => {
  const source = await readFile(new URL("../src/projects.ts", import.meta.url), "utf8");
  const start = source.indexOf("export async function withProjectWriter");
  const rest = source.slice(start);
  const next = rest.indexOf("\nexport async function", 1);
  const slice = next === -1 ? rest : rest.slice(0, next);
  assert.match(slice, /NotionIntegrationError/);
  assert.match(slice, /NotionExternalError/);
});
