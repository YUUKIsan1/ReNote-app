import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import test from "node:test";
import { createGoogleCalendarOAuthState } from "../src/google-calendar-oauth-state.ts";
import {
  completeGoogleCalendarOAuth,
  GoogleCalendarExternalError,
  GoogleCalendarIntegrationError,
  startGoogleCalendarOAuth,
} from "../src/google-calendar-oauth.ts";

const SUBJECT = "2f1cc6e1-8f0b-4db9-929f-511e157fe821";
const NOW = Date.parse("2026-09-19T00:00:00.000Z");
const env = {
  SECRET_KEY_BASE: "test-secret-key-base-with-enough-entropy",
  GOOGLE_CALENDAR_CLIENT_ID: "google-client-id",
  GOOGLE_CALENDAR_CLIENT_SECRET: "google-client-secret",
  GOOGLE_CALENDAR_OAUTH_REDIRECT_URI: "https://app.example.com/settings/google-calendar/callback",
};

test("builds the Rails-compatible Google authorization request", async () => {
  const payload = await startGoogleCalendarOAuth(SUBJECT, env, { now: NOW, nonce: new Uint8Array(16) });
  const url = new URL(payload.google_calendar_oauth.authorization_url);
  assert.equal(url.origin + url.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    client_id: env.GOOGLE_CALENDAR_CLIENT_ID,
    redirect_uri: env.GOOGLE_CALENDAR_OAUTH_REDIRECT_URI,
    response_type: "code",
    scope: "https://www.googleapis.com/auth/calendar.events",
    access_type: "offline",
    include_granted_scopes: "true",
    prompt: "consent",
    state: payload.google_calendar_oauth.state,
  });
});

test("exchanges a callback and upserts encrypted credentials", async () => {
  const state = await createGoogleCalendarOAuthState(SUBJECT, env.SECRET_KEY_BASE, { now: NOW, nonce: new Uint8Array(16) });
  const calls = [];
  const client = { async query(text, values) { calls.push({ text, values }); return { rows: [] }; } };
  const requests = [];
  const fetcher = async (input, init) => {
    requests.push({ input: String(input), init });
    if (String(input).includes("/token")) return Response.json({
      access_token: "access-token", refresh_token: "refresh-token", expires_in: 3600, scope: "calendar.readonly",
    });
    return Response.json({ id: "google-id", email: "user@example.com" });
  };

  const result = await completeGoogleCalendarOAuth(
    client, "7", SUBJECT, { code: " oauth-code ", state }, env, { fetcher, now: NOW },
  );
  assert.equal(requests.length, 2);
  assert.equal(requests[0].init.method, "POST");
  assert.match(requests[0].init.body, /code=oauth-code/);
  assert.equal(requests[1].init.headers.Authorization, "Bearer access-token");
  assert.match(calls[0].text, /^INSERT INTO google_calendar_connections/);
  assert.match(calls[0].text, /COALESCE\(EXCLUDED\.refresh_token_ciphertext, google_calendar_connections\.refresh_token_ciphertext\)/);
  assert.equal(calls[0].values[0], "7");
  assert.notEqual(calls[0].values[1], "access-token");
  assert.notEqual(calls[0].values[2], "refresh-token");
  assert.deepEqual(result.google_calendar_connection, {
    connected: true, google_account_email: "user@example.com",
    token_expires_at: "2026-09-19T01:00:00Z", last_sync_error: null,
  });
});

test("rejects invalid input and maps Google token failures", async () => {
  const client = { async query() { assert.fail("database must not be called"); } };
  await assert.rejects(
    completeGoogleCalendarOAuth(client, "7", SUBJECT, { code: "", state: "bad" }, env),
    GoogleCalendarIntegrationError,
  );
  const state = await createGoogleCalendarOAuthState(SUBJECT, env.SECRET_KEY_BASE, { now: NOW });
  await assert.rejects(
    completeGoogleCalendarOAuth(client, "7", SUBJECT, { code: "code", state }, env, {
      now: NOW, fetcher: async () => Response.json({ error: "invalid_grant" }, { status: 400 }),
    }),
    GoogleCalendarExternalError,
  );
});

test("fails closed when OAuth configuration is missing", async () => {
  await assert.rejects(startGoogleCalendarOAuth(SUBJECT, { ...env, GOOGLE_CALENDAR_CLIENT_ID: "" }), GoogleCalendarIntegrationError);
});

test("Hyperdrive writer rethrows Google Calendar OAuth domain errors instead of mapping them to 503", async () => {
  const source = await readFile(new URL("../src/projects.ts", import.meta.url), "utf8");
  const start = source.indexOf("export async function withProjectWriter");
  const rest = source.slice(start);
  const next = rest.indexOf("\nexport async function", 1);
  const slice = next === -1 ? rest : rest.slice(0, next);
  assert.match(slice, /GoogleCalendarIntegrationError/);
  assert.match(slice, /GoogleCalendarExternalError/);
});

test("isolated staging uses its own callback for both OAuth steps with the configured redirect URI", async () => {
  const staging = "https://staging.example.invalid";
  const config = {
    ...env, FRONTEND_URLS: staging,
    GOOGLE_CALENDAR_OAUTH_REDIRECT_URI: staging + "/calendar/google/callback",
  };
  const { google_calendar_oauth: oauth } = await startGoogleCalendarOAuth(SUBJECT, config);
  const expected = staging + "/calendar/google/callback";
  assert.equal(new URL(oauth.authorization_url).searchParams.get("redirect_uri"), expected);
  const exchanges = [];
  await completeGoogleCalendarOAuth({ async query() {} }, "7", SUBJECT, { state: oauth.state, code: "code" }, config, {
    fetcher: async (url, init) => {
      if (String(url).endsWith("/token")) exchanges.push(new URLSearchParams(init.body).get("redirect_uri"));
      return Response.json({ access_token: "fixture" });
    },
  });
  assert.deepEqual(exchanges, [expected]);
});

test("rejects an unrelated callback instead of sending a user to the wrong environment", async () => {
  await assert.rejects(startGoogleCalendarOAuth(SUBJECT, {
    ...env, FRONTEND_URLS: "https://production.example.invalid",
    GOOGLE_CALENDAR_OAUTH_REDIRECT_URI: "https://staging.example.invalid/calendar/google/callback",
  }), GoogleCalendarIntegrationError);
});

test("staging rejects a production callback instead of rewriting it", async () => {
  await assert.rejects(startGoogleCalendarOAuth(SUBJECT, {
    ...env, FRONTEND_URLS: "https://staging.example.invalid",
    GOOGLE_CALENDAR_OAUTH_REDIRECT_URI: "https://production.example.invalid/calendar/google/callback",
  }), /この環境と一致しません/);
});
