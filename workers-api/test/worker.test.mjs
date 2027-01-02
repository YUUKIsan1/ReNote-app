import assert from "node:assert/strict";
import test from "node:test";
import { generateKeyPair, SignJWT } from "jose";
import worker, { createWorker } from "../src/index.ts";
import { StorageCleanupError } from "../src/account-storage.ts";
import {
  ProjectBoardOrderError, ProjectForbiddenError, ProjectInviteForbiddenError, ProjectInviteNotFoundError,
  MemoNotFoundError, NotificationNotFoundError, ProjectStatusOptionOrderError, ProjectStatusOptionValidationError,
  ChannelInviteForbiddenError, ChannelInviteNotFoundError, ChannelNotFoundError,
  JournalReminderPreferenceRequestError,
  JournalEntryFilterError, JournalEntryNotFoundError, JournalEntryValidationError,
  FocusSessionActiveConflictError, FocusSessionInvalidTransitionError, FocusSessionNotFoundError, FocusSessionValidationError,
  PublicPostNotFoundError,
  PublicProfileNotFoundError,
  PeopleInviteNotFoundError,
  FollowPeerNotFoundError, SelfFollowError,
  MeValidationError,
  OnboardingValidationError,
  NotionPushConflictError,
  DatabaseUnavailableError, RejoinRequiredError, UserNotProvisionedError,
} from "../src/projects.ts";
import { GoogleCalendarExternalError, GoogleCalendarIntegrationError } from "../src/google-calendar-oauth.ts";
import { GoogleCalendarEventsExternalError, GoogleCalendarEventsIntegrationError } from "../src/google-calendar-events.ts";
import { NotionExternalError, NotionIntegrationError } from "../src/notion-oauth.ts";
import { NotionConnectionExternalError, NotionConnectionValidationError } from "../src/notion-connection-writes.ts";

const issuer = "https://example.supabase.co/auth/v1";
const secret = "a-test-secret-with-enough-entropy";
const subject = "2f1cc6e1-8f0b-4db9-929f-511e157fe821";
const env = {
  FRONTEND_URLS: "http://localhost:3000,https://app.example.com",
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_JWT_SECRET: secret,
};

async function token(overrides = {}) {
  const claims = { role: "authenticated", ...overrides };
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(subject)
    .setIssuer(issuer)
    .setAudience("authenticated")
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(new TextEncoder().encode(secret));
}

test("health is independent from auth and DB", async () => {
  const response = await worker.fetch(new Request("https://worker.example/api/v1/health"), {});
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: "ok" });
});

test("account deletion requires auth and the Rails confirmation before dispatching by subject", async () => {
  const calls = [];
  const accountWorker = createWorker(undefined, async (_runtimeEnv, sub, email) => { calls.push([sub, email]); });
  const url = "https://worker.example/api/v1/account";
  assert.equal((await accountWorker.fetch(new Request(url, { method: "DELETE" }), env)).status, 401);

  const authorization = `Bearer ${await token()}`;
  const invalid = await accountWorker.fetch(new Request(url, {
    method: "DELETE", headers: { authorization, "content-type": "application/json" }, body: JSON.stringify({ confirmation: "削除" }),
  }), env);
  assert.equal(invalid.status, 422);
  assert.equal((await invalid.json()).error.code, "confirmation_required");
  assert.deepEqual(calls, []);

  const malformed = await accountWorker.fetch(new Request(url, {
    method: "DELETE", headers: { authorization, "content-type": "application/json" }, body: "{",
  }), env);
  assert.equal(malformed.status, 400);
  assert.equal((await malformed.json()).error.code, "bad_request");

  const formEncoded = await accountWorker.fetch(new Request(url, {
    method: "DELETE", headers: { authorization, "content-type": "application/x-www-form-urlencoded" }, body: "confirmation=%E9%80%80%E4%BC%9A",
  }), env);
  assert.equal(formEncoded.status, 204);

  const queryParam = await accountWorker.fetch(new Request(`${url}?confirmation=%E9%80%80%E4%BC%9A`, {
    method: "DELETE", headers: { authorization },
  }), env);
  assert.equal(queryParam.status, 204);

  const deleted = await accountWorker.fetch(new Request(url, {
    method: "DELETE", headers: { authorization: `Bearer ${await token({ email: "ren@example.com" })}`, "content-type": "application/json" }, body: JSON.stringify({ confirmation: "退会" }),
  }), env);
  assert.equal(deleted.status, 204);
  assert.deepEqual(calls, [
    [subject, undefined], [subject, undefined], [subject, "ren@example.com"],
  ]);
});

test("account rejoin requires auth and dispatches the session to the writer", async () => {
  const calls = [];
  const accountWorker = createWorker(undefined, undefined, async (_runtimeEnv, session) => { calls.push(session); });
  const url = "https://worker.example/api/v1/account/rejoin";
  assert.equal((await accountWorker.fetch(new Request(url, { method: "POST" }), env)).status, 401);

  const response = await accountWorker.fetch(new Request(url, {
    method: "POST", headers: { authorization: `Bearer ${await token({ email: "ren@example.com" })}` },
  }), env);
  assert.equal(response.status, 204);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].subject, subject);
  assert.equal(calls[0].claims.email, "ren@example.com");
});

test("a withdrawn email surfaces as rejoin_required so the client shows the recreate screen", async () => {
  const accountWorker = createWorker(undefined, undefined, async () => { throw new RejoinRequiredError(); });
  const response = await accountWorker.fetch(new Request("https://worker.example/api/v1/account/rejoin", {
    method: "POST", headers: { authorization: `Bearer ${await token()}` },
  }), env);
  assert.equal(response.status, 409);
  const body = await response.json();
  assert.equal(body.error.code, "rejoin_required");
  assert.equal(body.error.message, "アカウントを作り直してください");
});

test("account deletion maps writer outages to service unavailable", async () => {
  const unavailable = createWorker(undefined, async () => { throw new DatabaseUnavailableError(); });
  const response = await unavailable.fetch(new Request("https://worker.example/api/v1/account", {
    method: "DELETE",
    headers: { authorization: `Bearer ${await token()}`, "content-type": "application/json" },
    body: JSON.stringify({ confirmation: "退会" }),
  }), env);
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error.code, "service_unavailable");
});

test("account deletion maps a Storage cleanup failure to a retryable 503", async () => {
  const failing = createWorker(undefined, async () => { throw new StorageCleanupError("Storage delete failed with status 500"); });
  const response = await failing.fetch(new Request("https://worker.example/api/v1/account", {
    method: "DELETE",
    headers: { authorization: `Bearer ${await token()}`, "content-type": "application/json" },
    body: JSON.stringify({ confirmation: "退会" }),
  }), env);
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.error.code, "service_unavailable");
  assert.match(body.error.message, /もう一度/);
});

test("public Post detail is anonymous and hides missing or draft slugs", async () => {
  const publicWorker = createWorker(() => ({
    async getPublicPost(slug) { return { post: { slug, title: "Public" } }; },
  }));
  const response = await publicWorker.fetch(new Request("https://worker.example/api/v1/posts/public-slug"), env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { post: { slug: "public-slug", title: "Public" } });

  const missingWorker = createWorker(() => ({ async getPublicPost() { throw new PublicPostNotFoundError(); } }));
  const missing = await missingWorker.fetch(new Request("https://worker.example/api/v1/posts/private-draft"), env);
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error.code, "not_found");
});

test("public Post timeline is anonymous and forwards Rails-compatible filters and bounds", async () => {
  const calls = [];
  const publicWorker = createWorker(() => ({
    async listPublicPosts(options) { calls.push(options); return { posts: [], meta: { page: options.page } }; },
  }));
  const response = await publicWorker.fetch(
    new Request("https://worker.example/api/v1/posts?page=2x&per_page=999&q=%23ship&post_format=slide"),
    env,
  );
  assert.equal(response.status, 200);
  assert.deepEqual(calls, [{ page: 2, perPage: 48, postFormat: "slide", q: "#ship" }]);
});

test("following Post timeline verifies an optional token and forwards its subject", async () => {
  const calls = [];
  const publicWorker = createWorker(() => ({
    async listPublicPosts(options) { calls.push(options); return { posts: [], meta: { page: 1 } }; },
  }));
  const headers = { Authorization: `Bearer ${await token()}` };
  const response = await publicWorker.fetch(new Request("https://worker.example/api/v1/posts?scope=following", { headers }), env);
  assert.equal(response.status, 200);
  assert.equal(calls[0].followingSubject, subject);

  const guestFallback = await publicWorker.fetch(new Request("https://worker.example/api/v1/posts?scope=following", {
    headers: { Authorization: "Bearer invalid" },
  }), env);
  assert.equal(guestFallback.status, 200);
  assert.equal(calls[1].followingSubject, undefined);
});

test("public Profile is anonymous, decodes the username, and maps unknown profiles to 404", async () => {
  const calls = [];
  const publicWorker = createWorker(() => ({
    async getPublicProfile(username) { calls.push(username); return { profile: { username }, posts: [] }; },
  }));
  const response = await publicWorker.fetch(new Request("https://worker.example/api/v1/profiles/Writer%2DOne"), env);
  assert.equal(response.status, 200);
  assert.deepEqual(calls, ["Writer-One"]);

  const missingWorker = createWorker(() => ({ async getPublicProfile() { throw new PublicProfileNotFoundError(); } }));
  const missing = await missingWorker.fetch(new Request("https://worker.example/api/v1/profiles/missing"), env);
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error.code, "not_found");

  const malformed = await publicWorker.fetch(new Request("https://worker.example/api/v1/profiles/%E0%A4%A"), env);
  assert.equal(malformed.status, 400);
  assert.equal((await malformed.json()).error.code, "bad_request");
});

test("People invite preview is anonymous and maps unknown or malformed public ids", async () => {
  const calls = [];
  const publicWorker = createWorker(() => ({
    async getPeopleInvite(publicId) { calls.push(publicId); return { invite: { public_id: publicId } }; },
  }));
  const response = await publicWorker.fetch(new Request("https://worker.example/api/v1/people/invites/RN%5FPUBLIC001"), env);
  assert.equal(response.status, 200);
  assert.deepEqual(calls, ["RN_PUBLIC001"]);

  const missingWorker = createWorker(() => ({ async getPeopleInvite() { throw new PeopleInviteNotFoundError(); } }));
  const missing = await missingWorker.fetch(new Request("https://worker.example/api/v1/people/invites/rn_missing001"), env);
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error.code, "not_found");

  const malformed = await publicWorker.fetch(new Request("https://worker.example/api/v1/people/invites/%E0%A4%A"), env);
  assert.equal(malformed.status, 400);
  assert.equal((await malformed.json()).error.code, "bad_request");
});

test("People search authenticates and forwards the raw query", async () => {
  const calls = [];
  const searchWorker = createWorker((_runtimeEnv, session) => ({
    async searchPeople(query) { calls.push({ authenticatedSubject: session.subject, query }); return { results: [] }; },
  }));
  const headers = { Authorization: `Bearer ${await token()}` };
  const response = await searchWorker.fetch(new Request("https://worker.example/api/v1/people/search?q=%40Peer", { headers }), env);
  assert.equal(response.status, 200);
  assert.deepEqual(calls, [{ authenticatedSubject: subject, query: "@Peer" }]);
});

test("Onboarding read authenticates and returns the current user state", async () => {
  const calls = []; const onboardingWorker = createWorker((_env, session) => ({
    async onboarding() { calls.push(session.subject); return { completed: false, user: { username: "user" } }; },
  }));
  const headers = { Authorization: `Bearer ${await token()}` };
  const response = await onboardingWorker.fetch(new Request("https://worker.example/api/v1/onboarding", { headers }), env);
  assert.equal(response.status, 200);
  assert.deepEqual(calls, [subject]);
});

test("Notion connection read authenticates and returns only the serialized state", async () => {
  const calls = [];
  const notionWorker = createWorker((_env, session) => ({
    async notionConnection() { calls.push(session.subject); return { notion_connection: { connected: false } }; },
  }));
  const headers = { Authorization: `Bearer ${await token()}` };
  const response = await notionWorker.fetch(new Request("https://worker.example/api/v1/integrations/notion/connection", { headers }), env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { notion_connection: { connected: false } });
  assert.deepEqual(calls, [subject]);
});

test("Notion connection writes forward the Rails envelope and map domain failures", async () => {
  const calls = [];
  const notionWorker = createWorker((_runtimeEnv, session) => ({
    async connectNotion(input) { calls.push({ method: "POST", authenticatedSubject: session.subject, input }); return { notion_connection: { connected: true } }; },
    async updateNotionConnection(input) { calls.push({ method: "PATCH", authenticatedSubject: session.subject, input }); return { notion_connection: { connected: true } }; },
  }));
  const headers = { Authorization: `Bearer ${await token()}`, "Content-Type": "application/json" };
  const body = { notion_connection: { access_token: "secret", sync_enabled: true } };
  for (const method of ["POST", "PATCH"]) {
    const response = await notionWorker.fetch(new Request("https://worker.example/api/v1/integrations/notion/connection", {
      method, headers, body: JSON.stringify(body),
    }), env);
    assert.equal(response.status, 200);
  }
  assert.deepEqual(calls, [
    { method: "POST", authenticatedSubject: subject, input: body.notion_connection },
    { method: "PATCH", authenticatedSubject: subject, input: body.notion_connection },
  ]);

  for (const [failure, status, code] of [
    [new NotionConnectionValidationError("invalid"), 422, "notion_integration_error"],
    [new NotionConnectionExternalError("failed"), 502, "notion_api_error"],
  ]) {
    const failingWorker = createWorker(() => ({ async connectNotion() { throw failure; } }));
    const failed = await failingWorker.fetch(new Request("https://worker.example/api/v1/integrations/notion/connection", {
      method: "POST", headers, body: JSON.stringify(body),
    }), env);
    assert.equal(failed.status, status);
    assert.equal((await failed.json()).error.code, code);
  }
});

test("Google Calendar connection read authenticates and returns only the serialized state", async () => {
  const calls = [];
  const calendarWorker = createWorker((_env, session) => ({
    async googleCalendarConnection() {
      calls.push(session.subject);
      return { google_calendar_connection: { connected: false } };
    },
  }));
  const headers = { Authorization: `Bearer ${await token()}` };
  const response = await calendarWorker.fetch(new Request(
    "https://worker.example/api/v1/integrations/google_calendar/connection", { headers },
  ), env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { google_calendar_connection: { connected: false } });
  assert.deepEqual(calls, [subject]);
});

test("Google Calendar disconnect authenticates and returns the disconnected state", async () => {
  const calls = [];
  const calendarWorker = createWorker((_env, session) => ({
    async disconnectGoogleCalendarConnection() {
      calls.push(session.subject);
      return { google_calendar_connection: { connected: false } };
    },
  }));
  const headers = { Authorization: `Bearer ${await token()}` };
  const response = await calendarWorker.fetch(new Request(
    "https://worker.example/api/v1/integrations/google_calendar/connection", { method: "DELETE", headers },
  ), env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { google_calendar_connection: { connected: false } });
  assert.deepEqual(calls, [subject]);
});

test("Google Calendar OAuth start authenticates and returns a user-bound authorization URL", async () => {
  const headers = { Authorization: `Bearer ${await token()}` };
  const response = await worker.fetch(new Request(
    "https://worker.example/api/v1/integrations/google_calendar/oauth/start", { method: "POST", headers },
  ), {
    ...env,
    SECRET_KEY_BASE: "test-secret-key-base-with-enough-entropy",
    GOOGLE_CALENDAR_CLIENT_ID: "google-client-id",
    GOOGLE_CALENDAR_OAUTH_REDIRECT_URI: "https://app.example.com/calendar/google/callback",
  });
  assert.equal(response.status, 200);
  const payload = await response.json();
  const url = new URL(payload.google_calendar_oauth.authorization_url);
  assert.equal(url.searchParams.get("state"), payload.google_calendar_oauth.state);
  assert.equal(url.searchParams.get("client_id"), "google-client-id");
});

test("Google Calendar OAuth callback forwards the authenticated subject and maps domain failures", async () => {
  const calls = [];
  const calendarWorker = createWorker((_runtimeEnv, session) => ({
    async completeGoogleCalendarOAuth(subject, input) {
      calls.push({ authenticatedSubject: session.subject, subject, input });
      return { google_calendar_connection: { connected: true } };
    },
  }));
  const headers = { Authorization: `Bearer ${await token()}`, "Content-Type": "application/json" };
  const body = { google_calendar_oauth: { code: "code", state: "state" } };
  const response = await calendarWorker.fetch(new Request(
    "https://worker.example/api/v1/integrations/google_calendar/oauth/callback",
    { method: "POST", headers, body: JSON.stringify(body) },
  ), env);
  assert.equal(response.status, 200);
  assert.deepEqual(calls, [{ authenticatedSubject: subject, subject, input: body.google_calendar_oauth }]);

  for (const [failure, status, code] of [
    [new GoogleCalendarIntegrationError("invalid state"), 422, "google_calendar_integration_error"],
    [new GoogleCalendarExternalError("token failed"), 502, "google_calendar_api_error"],
  ]) {
    const failingWorker = createWorker(() => ({ async completeGoogleCalendarOAuth() { throw failure; } }));
    const failed = await failingWorker.fetch(new Request(
      "https://worker.example/api/v1/integrations/google_calendar/oauth/callback",
      { method: "POST", headers, body: JSON.stringify(body) },
    ), env);
    assert.equal(failed.status, status);
    assert.equal((await failed.json()).error.code, code);
  }
});

test("Notion OAuth start authenticates and returns a user-bound authorization URL", async () => {
  const headers = { Authorization: `Bearer ${await token()}` };
  const response = await worker.fetch(new Request(
    "https://worker.example/api/v1/integrations/notion/oauth/start", { method: "POST", headers },
  ), {
    ...env,
    SECRET_KEY_BASE: "test-secret-key-base-with-enough-entropy",
    NOTION_CLIENT_ID: "notion-client-id",
    NOTION_OAUTH_REDIRECT_URI: "https://app.example.com/settings/integrations/notion/callback",
  });
  assert.equal(response.status, 200);
  const payload = await response.json();
  const url = new URL(payload.notion_oauth.authorization_url);
  assert.equal(url.searchParams.get("state"), payload.notion_oauth.state);
  assert.equal(url.searchParams.get("client_id"), "notion-client-id");
});

test("Notion sync authenticates and returns counts with refreshed connection state", async () => {
  const calls = [];
  const notionWorker = createWorker((_runtimeEnv, session) => ({
    async syncNotion() { calls.push(["sync", session.subject]); return { notion_sync: { synced_count: 2, notion_connection: { connected: true } } }; },
  }));
  const headers = { Authorization: `Bearer ${await token()}` };
  const response = await notionWorker.fetch(new Request("https://worker.example/api/v1/integrations/notion/sync", {
    method: "POST", headers,
  }), env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { notion_sync: { synced_count: 2, notion_connection: { connected: true } } });
  assert.deepEqual(calls, [["sync", subject]]);
});

test("Notion OAuth callback forwards the authenticated subject and maps domain failures", async () => {
  const calls = [];
  const notionWorker = createWorker((_runtimeEnv, session) => ({
    async completeNotionOAuth(subject, input) {
      calls.push({ authenticatedSubject: session.subject, subject, input });
      return { notion_connection: { connected: true } };
    },
  }));
  const headers = { Authorization: `Bearer ${await token()}`, "Content-Type": "application/json" };
  const body = { notion_oauth: { code: "code", state: "state" } };
  const response = await notionWorker.fetch(new Request(
    "https://worker.example/api/v1/integrations/notion/oauth/callback",
    { method: "POST", headers, body: JSON.stringify(body) },
  ), env);
  assert.equal(response.status, 200);
  assert.deepEqual(calls, [{ authenticatedSubject: subject, subject, input: body.notion_oauth }]);

  for (const [failure, status, code] of [
    [new NotionIntegrationError("invalid state"), 422, "notion_integration_error"],
    [new NotionExternalError("token failed"), 502, "notion_api_error"],
  ]) {
    const failingWorker = createWorker(() => ({ async completeNotionOAuth() { throw failure; } }));
    const failed = await failingWorker.fetch(new Request(
      "https://worker.example/api/v1/integrations/notion/oauth/callback",
      { method: "POST", headers, body: JSON.stringify(body) },
    ), env);
    assert.equal(failed.status, status);
    assert.equal((await failed.json()).error.code, code);
  }
});

test("Notion Document push forwards the owner document and maps conflicts", async () => {
  const calls = [];
  const notionWorker = createWorker(() => ({
    async pushNotionDocument(id) { calls.push(id); return { notion_push: { document_id: id } }; },
  }));
  const headers = { Authorization: `Bearer ${await token()}`, "Content-Type": "application/json" };
  const request = () => new Request("https://worker.example/api/v1/integrations/notion/push", {
    method: "POST", headers, body: JSON.stringify({ notion_push: { document_id: "9" } }),
  });
  const response = await notionWorker.fetch(request(), env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { notion_push: { document_id: "9" } });
  assert.deepEqual(calls, ["9"]);

  const failingWorker = createWorker(() => ({ async pushNotionDocument() { throw new NotionPushConflictError("conflict"); } }));
  const failed = await failingWorker.fetch(request(), env);
  assert.equal(failed.status, 409);
  assert.equal((await failed.json()).error.code, "notion_push_conflict");
});



test("Google Calendar events forwards the range and maps integration or Google failures", async () => {
  const calls = [];
  const calendarWorker = createWorker(() => ({
    async listGoogleCalendarEvents(range) { calls.push(range); return { events: [] }; },
  }));
  const headers = { Authorization: `Bearer ${await token()}` };
  const path = "/api/v1/integrations/google_calendar/events?start_at=2026-09-19T00%3A00%3A00Z&end_at=2026-09-20T00%3A00%3A00Z";
  const response = await calendarWorker.fetch(new Request(`https://worker.example${path}`, { headers }), env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { events: [] });
  assert.deepEqual(calls, [{ startAt: "2026-09-19T00:00:00Z", endAt: "2026-09-20T00:00:00Z" }]);

  for (const [failure, status, code] of [
    [new GoogleCalendarEventsIntegrationError("invalid range"), 422, "google_calendar_integration_error"],
    [new GoogleCalendarEventsExternalError("events failed"), 502, "google_calendar_api_error"],
  ]) {
    const failingWorker = createWorker(() => ({ async listGoogleCalendarEvents() { throw failure; } }));
    const failed = await failingWorker.fetch(new Request(`https://worker.example${path}`, { headers }), env);
    assert.equal(failed.status, status);
    assert.equal((await failed.json()).error.code, code);
  }
});

test("Notion disconnect authenticates and returns the disconnected state", async () => {
  const calls = [];
  const notionWorker = createWorker((_env, session) => ({
    async disconnectNotionConnection() { calls.push(session.subject); return { notion_connection: { connected: false } }; },
  }));
  const headers = { Authorization: `Bearer ${await token()}` };
  const response = await notionWorker.fetch(new Request("https://worker.example/api/v1/integrations/notion/connection", {
    method: "DELETE", headers,
  }), env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { notion_connection: { connected: false } });
  assert.deepEqual(calls, [subject]);
});

test("Onboarding update authenticates, forwards the payload, and maps validation errors", async () => {
  const calls = [];
  const onboardingWorker = createWorker((_env, session) => ({
    async updateOnboarding(input) {
      calls.push({ authenticatedSubject: session.subject, input });
      return { completed: true, user: input.onboarding };
    },
  }));
  const headers = { Authorization: `Bearer ${await token()}`, "Content-Type": "application/json" };
  const body = { onboarding: { display_name: "User", username: "user" } };
  const response = await onboardingWorker.fetch(new Request("https://worker.example/api/v1/onboarding", {
    method: "PATCH", headers, body: JSON.stringify(body),
  }), env);
  assert.equal(response.status, 200);
  assert.deepEqual(calls, [{ authenticatedSubject: subject, input: body }]);

  const invalidWorker = createWorker(() => ({
    async updateOnboarding() { throw new OnboardingValidationError({ username: ["is invalid"] }); },
  }));
  const invalid = await invalidWorker.fetch(new Request("https://worker.example/api/v1/onboarding", {
    method: "PATCH", headers, body: JSON.stringify(body),
  }), env);
  assert.equal(invalid.status, 422);
  assert.deepEqual((await invalid.json()).error.details, { username: ["is invalid"] });
});

test("Me update authenticates, forwards the payload, and maps validation errors", async () => {
  const calls = [];
  const meWorker = createWorker((_env, session) => ({
    async updateMe(input) { calls.push({ authenticatedSubject: session.subject, input }); return { user: { username: "new_name" } }; },
  }));
  const headers = { Authorization: `Bearer ${await token()}`, "Content-Type": "application/json" };
  const body = { user: { username: "New Name" } };
  const response = await meWorker.fetch(new Request("https://worker.example/api/v1/me", {
    method: "PATCH", headers, body: JSON.stringify(body),
  }), env);
  assert.equal(response.status, 200);
  assert.deepEqual(calls, [{ authenticatedSubject: subject, input: body }]);

  const invalidWorker = createWorker(() => ({
    async updateMe() { throw new MeValidationError({ bio: ["is too long"] }); },
  }));
  const invalid = await invalidWorker.fetch(new Request("https://worker.example/api/v1/me", {
    method: "PATCH", headers, body: JSON.stringify(body),
  }), env);
  assert.equal(invalid.status, 422);
  assert.deepEqual((await invalid.json()).error.details, { bio: ["is too long"] });

  const malformed = await meWorker.fetch(new Request("https://worker.example/api/v1/me", {
    method: "PATCH", headers, body: "{",
  }), env);
  assert.equal(malformed.status, 400);
  assert.equal((await malformed.json()).error.code, "bad_request");
});

test("Follow reads authenticate and dispatch each read contract", async () => {
  const calls = [];
  const followWorker = createWorker(() => ({
    async followNetwork(kind) { calls.push(["network", kind]); return { [kind]: [] }; },
    async followRecommendations() { calls.push(["recommendations"]); return { recommendations: [] }; },
    async searchFollowCandidates(query) { calls.push(["search", query]); return { results: [] }; },
    async followRelation(username) { calls.push(["relation", username]); return { relation: { status: "none" } }; },
  }));
  const headers = { Authorization: `Bearer ${await token()}` };
  for (const path of ["following", "followers", "recommendations", "search?q=Peer", "relation?username=Peer"]) {
    assert.equal((await followWorker.fetch(new Request(`https://worker.example/api/v1/follows/${path}`, { headers }), env)).status, 200);
  }
  assert.deepEqual(calls, [["network", "following"], ["network", "followers"], ["recommendations"], ["search", "Peer"], ["relation", "Peer"]]);

  const missing = createWorker(() => ({ async followRelation() { throw new FollowPeerNotFoundError(); } }));
  const response = await missing.fetch(new Request("https://worker.example/api/v1/follows/relation?username=missing", { headers }), env);
  assert.equal(response.status, 404);
  assert.equal((await response.json()).error.code, "user_not_found");
});

test("Follow writes authenticate, create, delete, and map domain errors", async () => {
  const calls = []; const writer = createWorker(() => ({
    async createFollow(input) { calls.push(["create", input]); return { follow: { id: "9" } }; },
    async deleteFollow(id) { calls.push(["delete", id]); },
  }));
  const headers = { Authorization: `Bearer ${await token()}`, "Content-Type": "application/json" };
  const created = await writer.fetch(new Request("https://worker.example/api/v1/follows", { method: "POST", headers, body: JSON.stringify({ public_id: "rn_peer000001" }) }), env);
  assert.equal(created.status, 201);
  const deleted = await writer.fetch(new Request("https://worker.example/api/v1/follows/2", { method: "DELETE", headers }), env);
  assert.equal(deleted.status, 204);
  assert.deepEqual(calls, [["create", { public_id: "rn_peer000001" }], ["delete", "2"]]);

  const self = createWorker(() => ({ async createFollow() { throw new SelfFollowError(); } }));
  const response = await self.fetch(new Request("https://worker.example/api/v1/follows", { method: "POST", headers, body: "{}" }), env);
  assert.equal(response.status, 422);
  assert.equal((await response.json()).error.code, "self_follow_not_allowed");
});

test("migrated routes require authentication", async () => {
  for (const path of [
    "/api/v1/onboarding",
    "/api/v1/follows/following",
    "/api/v1/people/search?q=peer",
    "/api/v1/projects",
    "/api/v1/projects/1/inbox",
    "/api/v1/inbox",
    "/api/v1/dashboard",
    "/api/v1/notifications",
    "/api/v1/memos",
    "/api/v1/memos/9",
    "/api/v1/documents",
    "/api/v1/documents/20",
    "/api/v1/documents/20/markdown",
    "/api/v1/tasks",
    "/api/v1/tasks/10",
    "/api/v1/tasks/10/transition",
    "/api/v1/tasks/10/approve",
    "/api/v1/tasks/10/partial_approve",
    "/api/v1/tasks/10/revise",
    "/api/v1/me?lite=true",
    "/api/v1/me?profile=true",
    "/api/v1/me",
    "/api/v1/projects/1/invite",
    "/api/v1/channels/focus/invite",
    "/api/v1/journal_reminder_preference",
    "/api/v1/journal_entries",
    "/api/v1/journal_entries/7",
    "/api/v1/focus_sessions",
  ]) {
    const response = await worker.fetch(new Request(`https://worker.example${path}`), env);
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: { code: "unauthorized", message: "認証が必要です" } });
  }
});

test("project routes authenticate and preserve the Rails envelopes", async () => {
  const calls = [];
  const projectWorker = createWorker(() => ({
    async list(params) {
      calls.push(["list", params]);
      return { projects: [{ id: "1", name: "Project" }] };
    },
    async show(id) {
      calls.push(["show", id]);
      return { project: { id, name: "Project" } };
    },
    async createProject(input) {
      calls.push(["createProject", input]);
      return { project: { id: "2", name: input.name, description: input.description ?? "", outcome: input.outcome ?? "" } };
    },
    async updateProject(id, input) {
      calls.push(["updateProject", id, input]);
      return { project: { id, name: "Project", outcome: input.outcome } };
    },
    async deleteProject(id) { calls.push(["deleteProject", id]); },
    async updateProjectBoardOrder(id, input) {
      calls.push(["updateProjectBoardOrder", id, input]);
      return { task: { id: input.moved_task_id, status: "in_progress" } };
    },
    async tasks(id, params) {
      calls.push(["tasks", id, params]);
      return { project: { id, name: "Project" }, status_options: [], tasks: [], next_cursor: null };
    },
    async inbox(id) {
      calls.push(["inbox", id]);
      return { project: { id, name: "Project" }, sections: [], progress: {} };
    },
  }));
  const headers = { authorization: `Bearer ${await token()}` };

  const created = await projectWorker.fetch(new Request("https://worker.example/api/v1/projects", {
    method: "POST", headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ project: { name: "Night Ops", outcome: "朝に完了" } }),
  }), env);
  assert.equal(created.status, 201);
  assert.equal((await created.json()).project.id, "2");

  const updated = await projectWorker.fetch(new Request("https://worker.example/api/v1/projects/1", {
    method: "PATCH", headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ project: { outcome: "朝に完了" } }),
  }), env);
  assert.equal(updated.status, 200);
  assert.equal((await updated.json()).project.outcome, "朝に完了");

  const deleted = await projectWorker.fetch(new Request("https://worker.example/api/v1/projects/1", {
    method: "DELETE", headers,
  }), env);
  assert.equal(deleted.status, 204);
  assert.equal(await deleted.text(), "");

  const reordered = await projectWorker.fetch(new Request("https://worker.example/api/v1/projects/1/board_order", {
    method: "PATCH", headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ moved_task_id: "10", target_section_key: "in_motion", task_ids: ["10"] }),
  }), env);
  assert.equal(reordered.status, 200);
  assert.equal((await reordered.json()).task.status, "in_progress");

  const list = await projectWorker.fetch(new Request("https://worker.example/api/v1/projects?q=roadmap&limit=2", { headers }), env);
  assert.equal(list.status, 200);
  assert.deepEqual(await list.json(), { projects: [{ id: "1", name: "Project" }] });

  const detail = await projectWorker.fetch(new Request("https://worker.example/api/v1/projects/1", { headers }), env);
  assert.equal(detail.status, 200);

  const tasks = await projectWorker.fetch(new Request("https://worker.example/api/v1/projects/1/tasks?status=pending&view=story&limit=3", { headers }), env);
  assert.equal(tasks.status, 200);
  const inbox = await projectWorker.fetch(new Request("https://worker.example/api/v1/projects/1/inbox", { headers }), env);
  assert.equal(inbox.status, 200);
  assert.deepEqual(await inbox.json(), { project: { id: "1", name: "Project" }, sections: [], progress: {} });
  assert.deepEqual(calls, [
    ["createProject", { name: "Night Ops", outcome: "朝に完了" }],
    ["updateProject", "1", { outcome: "朝に完了" }],
    ["deleteProject", "1"],
    ["updateProjectBoardOrder", "1", { moved_task_id: "10", target_section_key: "in_motion", task_ids: ["10"] }],
    ["list", { q: "roadmap", limit: 2 }],
    ["show", "1"],
    ["tasks", "1", { status: "pending", statusOptionId: undefined, delegationType: undefined, limit: 3, cursor: undefined, story: true }],
    ["inbox", "1"],
  ]);
});

test("project update maps the Rails owner-only contract", async () => {
  const projectWorker = createWorker(() => ({
    async updateProject() { throw new ProjectForbiddenError(); },
  }));
  const headers = { authorization: `Bearer ${await token()}`, "content-type": "application/json" };
  const response = await projectWorker.fetch(new Request("https://worker.example/api/v1/projects/1", {
    method: "PATCH", headers, body: JSON.stringify({ project: { outcome: "変更" } }),
  }), env);
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), {
    error: { code: "project_forbidden", message: "プロジェクト設定を変更できるのはオーナーだけです" },
  });
});

test("project board order requires auth and maps Rails lane errors", async () => {
  const path = "https://worker.example/api/v1/projects/1/board_order";
  const input = { moved_task_id: "10", target_section_key: "unknown", task_ids: ["10"] };
  const unauthorized = await worker.fetch(new Request(path, {
    method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(input),
  }), env);
  assert.equal(unauthorized.status, 401);

  const projectWorker = createWorker(() => ({
    async updateProjectBoardOrder() {
      throw new ProjectBoardOrderError("project_board_section_invalid", "指定されたレーンには移動できません");
    },
  }));
  const response = await projectWorker.fetch(new Request(path, {
    method: "PATCH", headers: { authorization: `Bearer ${await token()}`, "content-type": "application/json" },
    body: JSON.stringify(input),
  }), env);
  assert.equal(response.status, 422);
  assert.deepEqual(await response.json(), {
    error: { code: "project_board_section_invalid", message: "指定されたレーンには移動できません" },
  });
});

test("project status option routes preserve Rails methods and envelopes", async () => {
  const calls = [];
  const statusWorker = createWorker(() => ({
    async listProjectStatusOptions(id) { calls.push(["list", id]); return { status_options: [] }; },
    async createProjectStatusOption(id, input) { calls.push(["create", id, input]); return { status_option: { id: "91" } }; },
    async updateProjectStatusOption(id, optionId, input) { calls.push(["update", id, optionId, input]); return { status_option: { id: optionId } }; },
    async reorderProjectStatusOptions(id, ids) { calls.push(["reorder", id, ids]); return { status_options: ids.map((value) => ({ id: value })) }; },
    async deleteProjectStatusOption(id, optionId) { calls.push(["delete", id, optionId]); },
  }));
  const headers = { authorization: `Bearer ${await token()}`, "content-type": "application/json" };
  const base = "https://worker.example/api/v1/projects/3/status_options";
  assert.equal((await statusWorker.fetch(new Request(base, { headers }), env)).status, 200);
  assert.equal((await statusWorker.fetch(new Request(base, { method: "POST", headers,
    body: JSON.stringify({ status_option: { name: "レビュー", category: "in_progress" } }) }), env)).status, 201);
  assert.equal((await statusWorker.fetch(new Request(`${base}/91`, { method: "PATCH", headers,
    body: JSON.stringify({ status_option: { color: "purple" } }) }), env)).status, 200);
  assert.equal((await statusWorker.fetch(new Request(`${base}/reorder`, { method: "PATCH", headers,
    body: JSON.stringify({ status_option_ids: ["91"] }) }), env)).status, 200);
  assert.equal((await statusWorker.fetch(new Request(`${base}/91`, { method: "DELETE", headers }), env)).status, 204);
  assert.deepEqual(calls, [
    ["list", "3"],
    ["create", "3", { name: "レビュー", category: "in_progress" }],
    ["update", "3", "91", { color: "purple" }], ["reorder", "3", ["91"]], ["delete", "3", "91"],
  ]);
});

test("project status option errors map to Rails 422 envelopes", async () => {
  const headers = { authorization: `Bearer ${await token()}`, "content-type": "application/json" };
  const validationWorker = createWorker(() => ({ async createProjectStatusOption() {
    throw new ProjectStatusOptionValidationError("Name can't be blank", { name: ["can't be blank"] });
  } }));
  const validation = await validationWorker.fetch(new Request("https://worker.example/api/v1/projects/3/status_options", {
    method: "POST", headers, body: JSON.stringify({ status_option: { name: "", category: "todo" } }),
  }), env);
  assert.equal(validation.status, 422);
  assert.equal((await validation.json()).error.code, "validation_failed");

  const orderWorker = createWorker(() => ({ async reorderProjectStatusOptions() { throw new ProjectStatusOptionOrderError(); } }));
  const order = await orderWorker.fetch(new Request("https://worker.example/api/v1/projects/3/status_options/reorder", {
    method: "PATCH", headers, body: JSON.stringify({ status_option_ids: ["99"] }),
  }), env);
  assert.equal(order.status, 422);
  assert.equal((await order.json()).error.code, "project_status_option_order_invalid");
});

test("project invite routes preserve Rails methods, public preview, and owner-only errors", async () => {
  const calls = [];
  const inviteWorker = createWorker(() => ({
    async getProjectInvite(id) { calls.push(["show", id]); return { invite: null }; },
    async createProjectInvite(id) { calls.push(["create", id]); return { invite: { token: "issued", created_at: "2026-09-12T00:00:00Z" } }; },
    async deleteProjectInvite(id) { calls.push(["delete", id]); },
    async getProjectInvitePreview(token) { calls.push(["preview", token]); return { invite: { token, project: { id: "3", name: "Launch plan" } } }; },
    async joinProjectInvite(token) { calls.push(["join", token]); return { project: { id: "3", name: "Launch plan" }, already_member: false }; },
  }));
  const headers = { authorization: `Bearer ${await token()}` };
  for (const request of [
    new Request("https://worker.example/api/v1/projects/3/invite", { method: "POST" }),
    new Request("https://worker.example/api/v1/project-invites/publicToken/join", { method: "POST" }),
  ]) {
    const unauthorized = await inviteWorker.fetch(request, env);
    assert.equal(unauthorized.status, 401);
  }

  const shown = await inviteWorker.fetch(new Request("https://worker.example/api/v1/projects/3/invite", { headers }), env);
  assert.equal(shown.status, 200);
  assert.deepEqual(await shown.json(), { invite: null });

  const created = await inviteWorker.fetch(new Request("https://worker.example/api/v1/projects/3/invite", { method: "POST", headers }), env);
  assert.equal(created.status, 201);
  assert.equal((await created.json()).invite.token, "issued");

  const deleted = await inviteWorker.fetch(new Request("https://worker.example/api/v1/projects/3/invite", { method: "DELETE", headers }), env);
  assert.equal(deleted.status, 204);
  assert.equal(await deleted.text(), "");

  const preview = await inviteWorker.fetch(new Request("https://worker.example/api/v1/project-invites/publicToken"), env);
  assert.equal(preview.status, 200);
  assert.equal((await preview.json()).invite.project.name, "Launch plan");

  const joined = await inviteWorker.fetch(new Request("https://worker.example/api/v1/project-invites/publicToken/join", {
    method: "POST", headers,
  }), env);
  assert.equal(joined.status, 200);
  assert.equal((await joined.json()).already_member, false);

  assert.deepEqual(calls, [
    ["show", "3"], ["create", "3"], ["delete", "3"], ["preview", "publicToken"], ["join", "publicToken"],
  ]);
});

test("project invite errors map to Rails forbidden and not-found envelopes", async () => {
  const headers = { authorization: `Bearer ${await token()}` };
  const forbiddenWorker = createWorker(() => ({
    async createProjectInvite() { throw new ProjectInviteForbiddenError(); },
  }));
  const forbidden = await forbiddenWorker.fetch(new Request("https://worker.example/api/v1/projects/3/invite", {
    method: "POST", headers,
  }), env);
  assert.equal(forbidden.status, 403);
  assert.deepEqual(await forbidden.json(), {
    error: { code: "project_invite_forbidden", message: "招待リンクを管理できるのはオーナーだけです" },
  });

  const missingWorker = createWorker(() => ({
    async getProjectInvitePreview() { throw new ProjectInviteNotFoundError("missing-token"); },
    async joinProjectInvite() { throw new ProjectInviteNotFoundError("missing-token"); },
  }));
  const preview = await missingWorker.fetch(new Request("https://worker.example/api/v1/project-invites/missing-token"), env);
  assert.equal(preview.status, 404);
  const join = await missingWorker.fetch(new Request("https://worker.example/api/v1/project-invites/missing-token/join", {
    method: "POST", headers,
  }), env);
  assert.equal(join.status, 404);
});

test("channel invite routes preserve management, public preview, and authenticated join contracts", async () => {
  const calls = [];
  const channelInviteWorker = createWorker(() => ({
    async getChannelInvite(slug) { calls.push(["show", slug]); return { invite: null }; },
    async createChannelInvite(slug) { calls.push(["create", slug]); return { invite: { token: "issued", created_at: "2026-09-18T00:00:00Z" } }; },
    async deleteChannelInvite(slug) { calls.push(["delete", slug]); },
    async getChannelInvitePreview(token) { calls.push(["preview", token]); return { invite: { token, channel: { slug: "focus", name: "Focus" } } }; },
    async joinChannelInvite(token) { calls.push(["join", token]); return { channel: { slug: "focus", name: "Focus" }, already_member: false }; },
  }));
  const headers = { authorization: `Bearer ${await token()}` };
  for (const request of [
    new Request("https://worker.example/api/v1/channels/focus/invite", { method: "POST" }),
    new Request("https://worker.example/api/v1/channel-invites/publicToken/join", { method: "POST" }),
  ]) assert.equal((await channelInviteWorker.fetch(request, env)).status, 401);
  const shown = await channelInviteWorker.fetch(new Request("https://worker.example/api/v1/channels/focus/invite", { headers }), env);
  const created = await channelInviteWorker.fetch(new Request("https://worker.example/api/v1/channels/focus/invite", { method: "POST", headers }), env);
  const deleted = await channelInviteWorker.fetch(new Request("https://worker.example/api/v1/channels/focus/invite", { method: "DELETE", headers }), env);
  const preview = await channelInviteWorker.fetch(new Request("https://worker.example/api/v1/channel-invites/publicToken"), env);
  const joined = await channelInviteWorker.fetch(new Request("https://worker.example/api/v1/channel-invites/publicToken/join", { method: "POST", headers }), env);
  assert.deepEqual([shown.status, created.status, deleted.status, preview.status, joined.status], [200, 201, 204, 200, 200]);
  assert.deepEqual(calls, [["show", "focus"], ["create", "focus"], ["delete", "focus"], ["preview", "publicToken"], ["join", "publicToken"]]);

  const forbidden = createWorker(() => ({ async createChannelInvite() { throw new ChannelInviteForbiddenError(); } }));
  const denied = await forbidden.fetch(new Request("https://worker.example/api/v1/channels/focus/invite", { method: "POST", headers }), env);
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).error.code, "channel_invite_forbidden");
  const missing = createWorker(() => ({ async getChannelInvitePreview() { throw new ChannelInviteNotFoundError("missing"); } }));
  assert.equal((await missing.fetch(new Request("https://worker.example/api/v1/channel-invites/missing"), env)).status, 404);
});

test("global inbox authenticates and preserves the Rails envelope", async () => {
  const calls = [];
  const inboxWorker = createWorker(() => ({
    async globalInbox() {
      calls.push(["globalInbox"]);
      return { section: { key: "needs_judgment", label: "要判断" }, tasks: [{ id: "32", title: "メール下書き" }] };
    },
  }));
  const headers = { authorization: `Bearer ${await token()}` };

  const response = await inboxWorker.fetch(new Request("https://worker.example/api/v1/inbox", { headers }), env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    section: { key: "needs_judgment", label: "要判断" },
    tasks: [{ id: "32", title: "メール下書き" }],
  });
  assert.deepEqual(calls, [["globalInbox"]]);

  const write = await inboxWorker.fetch(new Request("https://worker.example/api/v1/inbox", { method: "POST", headers }), env);
  assert.equal(write.status, 404);
});

test("dashboard authenticates and forwards lite mode", async () => {
  const calls = [];
  const dashboardWorker = createWorker(() => ({
    async dashboard(options) {
      calls.push(["dashboard", options]);
      return { tasks: [], projects: [], operator_announcements: [] };
    },
  }));
  const headers = { authorization: `Bearer ${await token()}` };

  const response = await dashboardWorker.fetch(new Request("https://worker.example/api/v1/dashboard?lite=1", { headers }), env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { tasks: [], projects: [], operator_announcements: [] });
  const announcements = await dashboardWorker.fetch(new Request("https://worker.example/api/v1/dashboard?announcements_only=1", { headers }), env);
  assert.equal(announcements.status, 200);
  assert.deepEqual(calls, [
    ["dashboard", { lite: true, announcementsOnly: false }],
    ["dashboard", { lite: false, announcementsOnly: true }],
  ]);

  const write = await dashboardWorker.fetch(new Request("https://worker.example/api/v1/dashboard", { method: "POST", headers }), env);
  assert.equal(write.status, 404);
});

test("calendar read authenticates and forwards the requested range", async () => {
  const calls = [];
  const calendarWorker = createWorker(() => ({
    async calendar(params) { calls.push(params); return { lists: [], events: [], connections: [] }; },
  }));
  const response = await calendarWorker.fetch(new Request(
    "https://worker.example/api/v1/calendar?start_at=2026-06-01T00%3A00%3A00%2B09%3A00&end_at=2026-06-08T00%3A00%3A00%2B09%3A00&project_id=42",
    { headers: { authorization: `Bearer ${await token()}` } },
  ), env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { lists: [], events: [], connections: [] });
  assert.deepEqual(calls, [{ startAt: "2026-06-01T00:00:00+09:00", endAt: "2026-06-08T00:00:00+09:00", projectId: "42" }]);
});

test("calendar list writes preserve create, update, and replacement delete envelopes", async () => {
  const calls = [];
  const listWorker = createWorker(() => ({
    async createCalendarList(input) { calls.push(["create", input]); return { list: { id: "2" } }; },
    async updateCalendarList(id, input) { calls.push(["update", id, input]); return { list: { id } }; },
    async deleteCalendarList(id) { calls.push(["delete", id]); return { replacement_list: { id: "3" } }; },
  }));
  const headers = { authorization: `Bearer ${await token()}`, "content-type": "application/json" };
  const created = await listWorker.fetch(new Request("https://worker.example/api/v1/calendar/lists", { method: "POST", headers, body: JSON.stringify({ calendar_list: { name: "会議" } }) }), env);
  assert.equal(created.status, 201);
  const updated = await listWorker.fetch(new Request("https://worker.example/api/v1/calendar/lists/2", { method: "PATCH", headers, body: JSON.stringify({ calendar_list: { color: "sky" } }) }), env);
  assert.equal(updated.status, 200);
  const deleted = await listWorker.fetch(new Request("https://worker.example/api/v1/calendar/lists/2", { method: "DELETE", headers }), env);
  assert.equal(deleted.status, 200);
  assert.deepEqual(calls, [["create", { name: "会議" }], ["update", "2", { color: "sky" }], ["delete", "2"]]);
});

test("calendar event owner writes preserve create and update envelopes", async () => {
  const calls = [];
  const eventWorker = createWorker(() => ({
    async createCalendarEvent(input) { calls.push(["create", input]); return { event: { id: "9" } }; },
    async updateCalendarEvent(id, input) { calls.push(["update", id, input]); return { event: { id } }; },
  }));
  const headers = { authorization: `Bearer ${await token()}`, "content-type": "application/json" };
  const input = { calendar_list_id: "2", title: "Meet", start_at: "2026-06-02T10:00:00+09:00", end_at: "2026-06-02T10:30:00+09:00" };
  const created = await eventWorker.fetch(new Request("https://worker.example/api/v1/calendar/events", { method: "POST", headers, body: JSON.stringify({ calendar_event: input }) }), env);
  assert.equal(created.status, 201);
  const updated = await eventWorker.fetch(new Request("https://worker.example/api/v1/calendar/events/9", { method: "PATCH", headers, body: JSON.stringify({ calendar_event: input }) }), env);
  assert.equal(updated.status, 200);
  assert.deepEqual(calls, [["create", input], ["update", "9", input]]);
});

test("notification routes authenticate and preserve Rails envelopes", async () => {
  const calls = [];
  const notificationsWorker = createWorker(() => ({
    async notifications() {
      calls.push(["notifications"]);
      return { notifications: [{ id: "9", kind: "journal_reminder" }] };
    },
    async updateNotificationReadState(id, isRead) {
      calls.push(["updateNotificationReadState", id, isRead]);
      return { notification: { id, is_read: isRead } };
    },
    async markAllNotificationsRead() { calls.push(["markAllNotificationsRead"]); },
    async deleteNotification(id) { calls.push(["deleteNotification", id]); },
  }));
  const headers = { authorization: `Bearer ${await token()}` };
  for (const request of [
    new Request("https://worker.example/api/v1/notifications/9", { method: "PATCH" }),
    new Request("https://worker.example/api/v1/notifications/mark_all_read", { method: "PATCH" }),
    new Request("https://worker.example/api/v1/notifications/9", { method: "DELETE" }),
  ]) {
    assert.equal((await notificationsWorker.fetch(request, env)).status, 401);
  }
  const response = await notificationsWorker.fetch(new Request("https://worker.example/api/v1/notifications", { headers }), env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { notifications: [{ id: "9", kind: "journal_reminder" }] });
  assert.deepEqual(calls, [["notifications"]]);

  const updated = await notificationsWorker.fetch(new Request("https://worker.example/api/v1/notifications/9", {
    method: "PATCH", headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ notification: { is_read: true } }),
  }), env);
  assert.equal(updated.status, 200);
  assert.deepEqual(await updated.json(), { notification: { id: "9", is_read: true } });

  const marked = await notificationsWorker.fetch(new Request("https://worker.example/api/v1/notifications/mark_all_read", { method: "PATCH", headers }), env);
  assert.equal(marked.status, 204);
  const deleted = await notificationsWorker.fetch(new Request("https://worker.example/api/v1/notifications/9", { method: "DELETE", headers }), env);
  assert.equal(deleted.status, 204);
  assert.deepEqual(calls, [
    ["notifications"], ["updateNotificationReadState", "9", true], ["markAllNotificationsRead"], ["deleteNotification", "9"],
  ]);
});

test("notification writes reject invalid input and map missing records", async () => {
  const notificationsWorker = createWorker(() => ({
    async updateNotificationReadState() { throw new NotificationNotFoundError("9"); },
  }));
  const headers = { authorization: `Bearer ${await token()}`, "content-type": "application/json" };
  const invalid = await notificationsWorker.fetch(new Request("https://worker.example/api/v1/notifications/9", {
    method: "PATCH", headers, body: JSON.stringify({ notification: {} }),
  }), env);
  assert.equal(invalid.status, 400);

  const missing = await notificationsWorker.fetch(new Request("https://worker.example/api/v1/notifications/9", {
    method: "PATCH", headers, body: JSON.stringify({ notification: { is_read: false } }),
  }), env);
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error.code, "not_found");
});

test("notification update casts Rails-compatible boolean values", async () => {
  const values = [];
  const notificationsWorker = createWorker(() => ({
    async updateNotificationReadState(_id, isRead) {
      values.push(isRead);
      return { notification: { id: "9", is_read: isRead } };
    },
  }));
  const headers = { authorization: `Bearer ${await token()}`, "content-type": "application/json" };
  for (const [raw, expected] of [["off", false], ["yes", true]]) {
    const response = await notificationsWorker.fetch(new Request("https://worker.example/api/v1/notifications/9", {
      method: "PATCH", headers, body: JSON.stringify({ notification: { is_read: raw } }),
    }), env);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).notification.is_read, expected);
  }
  assert.deepEqual(values, [false, true]);
});

test("journal reminder preference routes preserve read, partial update, and bad-request contracts", async () => {
  const calls = [];
  const reminderWorker = createWorker(() => ({
    async getJournalReminderPreference() { calls.push(["show"]); return { reminder: { enabled: false, time: "21:00" } }; },
    async updateJournalReminderPreference(input) { calls.push(["update", input]); return { reminder: { enabled: true, time: "20:30" } }; },
  }));
  const headers = { authorization: `Bearer ${await token()}`, "content-type": "application/json" };
  const shown = await reminderWorker.fetch(new Request("https://worker.example/api/v1/journal_reminder_preference", { headers }), env);
  const updated = await reminderWorker.fetch(new Request("https://worker.example/api/v1/journal_reminder_preference", {
    method: "PATCH", headers, body: JSON.stringify({ reminder: { enabled: true } }),
  }), env);
  assert.deepEqual([shown.status, updated.status], [200, 200]);
  assert.deepEqual(calls, [["show"], ["update", { enabled: true }]]);

  const invalidWorker = createWorker(() => ({ async updateJournalReminderPreference() {
    throw new JournalReminderPreferenceRequestError("時刻はHH:MM形式で指定してください");
  } }));
  const invalid = await invalidWorker.fetch(new Request("https://worker.example/api/v1/journal_reminder_preference", {
    method: "PATCH", headers, body: JSON.stringify({ reminder: { time: "tonight" } }),
  }), env);
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).error.code, "bad_request");
});

test("journal entry routes preserve list, summary, CRUD, and owner-scoped errors", async () => {
  const calls = [];
  const journalWorker = createWorker(() => ({
    async listJournalEntries(input) { calls.push(["list", input]); return input.summary === "dates" ? { journal_entry_dates: [] } : { journal_entries: [] }; },
    async getJournalEntry(id) { calls.push(["show", id]); return { journal_entry: { id } }; },
    async createJournalEntry(input) { calls.push(["create", input]); return { journal_entry: { id: "8" } }; },
    async updateJournalEntry(id, input) { calls.push(["update", id, input]); return { journal_entry: { id } }; },
    async deleteJournalEntry(id) { calls.push(["delete", id]); },
  }));
  const headers = { authorization: `Bearer ${await token()}`, "content-type": "application/json" };
  const listed = await journalWorker.fetch(new Request("https://worker.example/api/v1/journal_entries?from=2026-08-03&to=2026-08-09&summary=dates", { headers }), env);
  const shown = await journalWorker.fetch(new Request("https://worker.example/api/v1/journal_entries/7", { headers }), env);
  const created = await journalWorker.fetch(new Request("https://worker.example/api/v1/journal_entries", { method: "POST", headers, body: JSON.stringify({ journal_entry: { entry_date: "2026-08-05", body: "Plan" } }) }), env);
  const updated = await journalWorker.fetch(new Request("https://worker.example/api/v1/journal_entries/7", { method: "PATCH", headers, body: JSON.stringify({ journal_entry: { body: "Done" } }) }), env);
  const deleted = await journalWorker.fetch(new Request("https://worker.example/api/v1/journal_entries/7", { method: "DELETE", headers }), env);
  assert.deepEqual([listed.status, shown.status, created.status, updated.status, deleted.status], [200, 200, 201, 200, 204]);
  assert.deepEqual(calls, [
    ["list", { from: "2026-08-03", to: "2026-08-09", summary: "dates" }], ["show", "7"],
    ["create", { entry_date: "2026-08-05", body: "Plan" }], ["update", "7", { body: "Done" }], ["delete", "7"],
  ]);

  for (const [error, status, code] of [
    [new JournalEntryFilterError("date"), 400, "invalid_parameter"],
    [new JournalEntryNotFoundError("7"), 404, "not_found"],
    [new JournalEntryValidationError({ body: ["can't be blank"] }), 422, "validation_failed"],
  ]) {
    const failing = createWorker(() => ({ async getJournalEntry() { throw error; } }));
    const response = await failing.fetch(new Request("https://worker.example/api/v1/journal_entries/7", { headers }), env);
    assert.equal(response.status, status);
    assert.equal((await response.json()).error.code, code);
  }
});

test("focus session read preserves channel and Rails boolean query options", async () => {
  const calls = [];
  const focusWorker = createWorker(() => ({
    async focusSessions(options) { calls.push(options); return { active_session: null, active_members: [] }; },
  }));
  const headers = { authorization: `Bearer ${await token()}` };
  const response = await focusWorker.fetch(new Request(
    "https://worker.example/api/v1/focus_sessions?channel_slug=focus&include_summary=false", { headers },
  ), env);
  assert.equal(response.status, 200);
  assert.deepEqual(calls, [{ channelSlug: "focus", includeSummary: false }]);
});

test("focus session writes preserve lifecycle envelopes and mapped conflicts", async () => {
  const calls = [];
  const focusWorker = createWorker(() => ({
    async createFocusSession(input) { calls.push(["create", input]); return { data: { id: "12", status: "running" } }; },
    async transitionFocusSession(id, action) { calls.push([action, id]); return { data: { id, status: action } }; },
  }));
  const headers = { authorization: `Bearer ${await token()}`, "content-type": "application/json" };
  const created = await focusWorker.fetch(new Request("https://worker.example/api/v1/focus_sessions", {
    method: "POST", headers, body: JSON.stringify({ planned_seconds: 1500, task_id: "8" }),
  }), env);
  const paused = await focusWorker.fetch(new Request("https://worker.example/api/v1/focus_sessions/12/pause", { method: "PATCH", headers }), env);
  const resumed = await focusWorker.fetch(new Request("https://worker.example/api/v1/focus_sessions/12/resume", { method: "PATCH", headers }), env);
  const completed = await focusWorker.fetch(new Request("https://worker.example/api/v1/focus_sessions/12/complete", { method: "PATCH", headers }), env);
  assert.deepEqual([created.status, paused.status, resumed.status, completed.status], [201, 200, 200, 200]);
  assert.deepEqual(calls, [["create", { planned_seconds: 1500, task_id: "8" }], ["pause", "12"], ["resume", "12"], ["complete", "12"]]);

  for (const [error, status, code] of [
    [new FocusSessionActiveConflictError(), 422, "focus_already_active"],
    [new FocusSessionInvalidTransitionError(), 409, "invalid_focus_transition"],
    [new FocusSessionNotFoundError(), 404, "not_found"],
    [new FocusSessionValidationError({ planned_seconds: ["invalid"] }), 422, "validation_failed"],
  ]) {
    const failing = createWorker(() => ({ async createFocusSession() { throw error; } }));
    const response = await failing.fetch(new Request("https://worker.example/api/v1/focus_sessions", {
      method: "POST", headers, body: "{}",
    }), env);
    assert.equal(response.status, status);
    assert.equal((await response.json()).error.code, code);
  }
});

test("memo reads authenticate and preserve Rails envelopes", async () => {
  const calls = [];
  const memoWorker = createWorker(() => ({
    async listMemos(options) { calls.push(["listMemos", options]); return { memos: [{ id: "9" }] }; },
    async getMemo(id) { calls.push(["getMemo", id]); return { memo: { id } }; },
  }));
  const headers = { authorization: `Bearer ${await token()}` };
  const list = await memoWorker.fetch(new Request("https://worker.example/api/v1/memos?q=note&limit=99", { headers }), env);
  assert.equal(list.status, 200);
  assert.deepEqual(await list.json(), { memos: [{ id: "9" }] });
  const show = await memoWorker.fetch(new Request("https://worker.example/api/v1/memos/9", { headers }), env);
  assert.equal(show.status, 200);
  assert.deepEqual(await show.json(), { memo: { id: "9" } });
  assert.deepEqual(calls, [["listMemos", { q: "note", limit: 50 }], ["getMemo", "9"]]);
});

test("channel reads authenticate, dispatch query params, and map inaccessible slugs to 404", async () => {
  const calls = [];
  const channelWorker = createWorker(() => ({
    async listChannels(pinned) { calls.push(["listChannels", pinned]); return { data: [] }; },
    async getChannel(slug) { calls.push(["getChannel", slug]); return { data: { slug } }; },
    async listChannelMemos(slug, options) { calls.push(["listChannelMemos", slug, options]); return { data: [], meta: { total: 0 } }; },
  }));
  const headers = { authorization: `Bearer ${await token()}` };
  assert.equal((await channelWorker.fetch(new Request("https://worker.example/api/v1/channels"), env)).status, 401);
  assert.equal((await channelWorker.fetch(new Request("https://worker.example/api/v1/channels?pinned=yes", { headers }), env)).status, 200);
  assert.equal((await channelWorker.fetch(new Request("https://worker.example/api/v1/channels/team%20focus", { headers }), env)).status, 200);
  assert.equal((await channelWorker.fetch(new Request("https://worker.example/api/v1/channels/team%20focus/memos?page=0&per_page=500", { headers }), env)).status, 200);
  assert.deepEqual(calls, [
    ["listChannels", true], ["getChannel", "team focus"],
    ["listChannelMemos", "team focus", { page: 1, perPage: 100 }],
  ]);

  const missingWorker = createWorker(() => ({ async getChannel() { throw new ChannelNotFoundError(); } }));
  const missing = await missingWorker.fetch(new Request("https://worker.example/api/v1/channels/private", { headers }), env);
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error.code, "not_found");
});

test("channel owner writes preserve methods, envelopes, and Rails boolean casting", async () => {
  const calls = [];
  const channelWorker = createWorker(() => ({
    async createChannel(input) { calls.push(["create", input]); return { data: { slug: "focus" } }; },
    async updateChannel(slug, input) { calls.push(["update", slug, input]); return { data: { slug } }; },
    async pinChannel(slug, pinned) { calls.push(["pin", slug, pinned]); return { data: { slug, pinned } }; },
    async reorderChannels(slugs) { calls.push(["reorder", slugs]); return { data: [] }; },
    async deleteChannel(slug) { calls.push(["delete", slug]); },
  }));
  const headers = { authorization: `Bearer ${await token()}`, "content-type": "application/json" };
  const request = (path, method, body) => channelWorker.fetch(new Request(`https://worker.example${path}`, {
    method, headers, body: body == null ? undefined : JSON.stringify(body),
  }), env);
  assert.equal((await request("/api/v1/channels", "POST", { channel: { name: "Focus" } })).status, 201);
  assert.equal((await request("/api/v1/channels/focus", "PATCH", { channel: { pinned: "off" } })).status, 200);
  assert.equal((await request("/api/v1/channels/focus/pin", "PATCH", { pinned: "yes" })).status, 200);
  assert.equal((await request("/api/v1/channels/reorder", "PATCH", { channel_slugs: ["focus"] })).status, 200);
  assert.equal((await request("/api/v1/channels/focus", "DELETE")).status, 204);
  assert.deepEqual(calls, [
    ["create", { name: "Focus" }], ["update", "focus", { pinned: false }], ["pin", "focus", true],
    ["reorder", ["focus"]], ["delete", "focus"],
  ]);
});

test("channel member routes dispatch list, public-id add, and user-id removal", async () => {
  const calls = [];
  const channelWorker = createWorker(() => ({
    async listChannelMembers(slug) { calls.push(["list", slug]); return { data: [] }; },
    async addChannelMember(slug, input) { calls.push(["add", slug, input]); return { data: { id: 4 } }; },
    async removeChannelMember(slug, userId) { calls.push(["remove", slug, userId]); },
  }));
  const headers = { authorization: `Bearer ${await token()}`, "content-type": "application/json" };
  const listed = await channelWorker.fetch(new Request("https://worker.example/api/v1/channels/focus/members", { headers }), env);
  const added = await channelWorker.fetch(new Request("https://worker.example/api/v1/channels/focus/members", {
    method: "POST", headers, body: JSON.stringify({ public_id: "RN_MEMBER000" }),
  }), env);
  const removed = await channelWorker.fetch(new Request("https://worker.example/api/v1/channels/focus/members/8", { method: "DELETE", headers }), env);
  assert.deepEqual([listed.status, added.status, removed.status], [200, 201, 204]);
  assert.deepEqual(calls, [["list", "focus"], ["add", "focus", { publicId: "RN_MEMBER000", username: undefined }], ["remove", "focus", "8"]]);
});

test("open channel routes authenticate and dispatch listing, joining and leaving", async () => {
  const calls = [];
  const app = createWorker(() => ({
    async listOpenChannels(options) { calls.push(["list", options]); return { data: [], meta: { total: 0 } }; },
    async joinOpenChannel(slug) { calls.push(["join", slug]); if (slug === "closed") throw new ChannelNotFoundError(slug); return { channel: { slug }, already_member: false }; },
    async leaveChannel(slug) { calls.push(["leave", slug]); },
  }));
  const headers = { authorization: `Bearer ${await token()}` };
  const send = (path, method, auth = headers) => app.fetch(new Request(`https://worker.example/api/v1${path}`, { method, headers: auth }), env);
  for (const [path, method] of [["/open-channels", "GET"], ["/open-channels/focus/join", "POST"], ["/channels/focus/membership", "DELETE"]]) {
    assert.equal((await send(path, method, {})).status, 401);
  }
  assert.equal((await send("/open-channels?page=2&per_page=500", "GET")).status, 200);
  assert.equal((await send("/open-channels/team%20focus/join", "POST")).status, 200);
  assert.equal((await send("/open-channels/closed/join", "POST")).status, 404);
  assert.equal((await send("/channels/focus/membership", "DELETE")).status, 204);
  assert.deepEqual(calls, [["list", { page: 2, perPage: 100 }], ["join", "team focus"], ["join", "closed"], ["leave", "focus"]]);
});

test("memo delete authenticates, returns no content, and preserves not found", async () => {
  const calls = [];
  const memoWorker = createWorker(() => ({
    async deleteMemo(id) { calls.push(["deleteMemo", id]); },
  }));
  const headers = { authorization: `Bearer ${await token()}` };
  assert.equal((await memoWorker.fetch(new Request("https://worker.example/api/v1/memos/9", { method: "DELETE" }), env)).status, 401);
  const deleted = await memoWorker.fetch(new Request("https://worker.example/api/v1/memos/9", { method: "DELETE", headers }), env);
  assert.equal(deleted.status, 204);
  assert.equal(await deleted.text(), "");
  assert.deepEqual(calls, [["deleteMemo", "9"]]);

  const missingWorker = createWorker(() => ({
    async deleteMemo(id) { throw new MemoNotFoundError(id); },
  }));
  const missing = await missingWorker.fetch(new Request("https://worker.example/api/v1/memos/404", { method: "DELETE", headers }), env);
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error.code, "not_found");
});

test("memo delegate authenticates and preserves the Rails created envelope", async () => {
  const calls = [];
  const memoWorker = createWorker(() => ({
    async delegateMemo(id) {
      calls.push(["delegateMemo", id]);
      return { memo: { id, status: "accepted" }, task: { id: "12", title: "委託", status: "waiting_approval" } };
    },
  }));
  const headers = { authorization: `Bearer ${await token()}` };
  assert.equal((await memoWorker.fetch(new Request("https://worker.example/api/v1/memos/9/delegate", { method: "POST" }), env)).status, 401);
  const response = await memoWorker.fetch(new Request("https://worker.example/api/v1/memos/9/delegate", { method: "POST", headers }), env);
  assert.equal(response.status, 201);
  assert.equal((await response.json()).task.status, "waiting_approval");
  assert.deepEqual(calls, [["delegateMemo", "9"]]);

  for (const [error, status, code] of [
    [new MemoNotFoundError("404"), 404, "not_found"],
  ]) {
    const failedWorker = createWorker(() => ({ async delegateMemo() { throw error; } }));
    const failed = await failedWorker.fetch(new Request("https://worker.example/api/v1/memos/404/delegate", { method: "POST", headers }), env);
    assert.equal(failed.status, status);
    assert.equal((await failed.json()).error.code, code);
  }
});

test("memo share routes preserve owner list, disabled create, and delete contracts", async () => {
  const calls = [];
  const shareWorker = createWorker(() => ({
    async listMemoShares(id) { calls.push(["listMemoShares", id]); return { shares: [{ id: "4" }] }; },
    async rejectMemoShareCreation(id) { calls.push(["rejectMemoShareCreation", id]); throw new (await import("../src/projects.ts")).MemoShareCreateDisabledError(); },
    async deleteMemoShare(memoId, shareId) { calls.push(["deleteMemoShare", memoId, shareId]); },
  }));
  const headers = { authorization: `Bearer ${await token()}` };
  const list = await shareWorker.fetch(new Request("https://worker.example/api/v1/memos/9/shares", { headers }), env);
  assert.equal(list.status, 200);
  assert.deepEqual(await list.json(), { shares: [{ id: "4" }] });
  const created = await shareWorker.fetch(new Request("https://worker.example/api/v1/memos/9/shares", { method: "POST", headers }), env);
  assert.equal(created.status, 410);
  assert.equal((await created.json()).error.code, "memo_share_create_disabled");
  const deleted = await shareWorker.fetch(new Request("https://worker.example/api/v1/memos/9/shares/4", { method: "DELETE", headers }), env);
  assert.equal(deleted.status, 204);
  assert.deepEqual(calls, [["listMemoShares", "9"], ["rejectMemoShareCreation", "9"], ["deleteMemoShare", "9", "4"]]);
});

test("memo collaboration routes dispatch Channel assignment and comment contracts", async () => {
  const calls = [];
  const collaborationWorker = createWorker(() => ({
    async addMemoChannels(id, channelIds) { calls.push(["addMemoChannels", id, channelIds]); return { data: [] }; },
    async deleteMemoChannel(memoId, channelId) { calls.push(["deleteMemoChannel", memoId, channelId]); },
    async listMemoComments(id) { calls.push(["listMemoComments", id]); return { comments: [] }; },
    async createMemoComment(id, body) { calls.push(["createMemoComment", id, body]); return { comment: { id: "5", body } }; },
  }));
  const headers = { authorization: `Bearer ${await token()}`, "content-type": "application/json" };
  const assigned = await collaborationWorker.fetch(new Request("https://worker.example/api/v1/memos/9/channels", {
    method: "POST", headers, body: JSON.stringify({ channel_ids: [2] }),
  }), env);
  assert.equal(assigned.status, 200);
  const removed = await collaborationWorker.fetch(new Request("https://worker.example/api/v1/memos/9/channels/2", { method: "DELETE", headers }), env);
  assert.equal(removed.status, 204);
  const listed = await collaborationWorker.fetch(new Request("https://worker.example/api/v1/memos/9/comments", { headers }), env);
  assert.equal(listed.status, 200);
  const created = await collaborationWorker.fetch(new Request("https://worker.example/api/v1/memos/9/comments", {
    method: "POST", headers, body: JSON.stringify({ comment: { body: "hello" } }),
  }), env);
  assert.equal(created.status, 201);
  assert.deepEqual(calls, [
    ["addMemoChannels", "9", ["2"]], ["deleteMemoChannel", "9", "2"],
    ["listMemoComments", "9"], ["createMemoComment", "9", "hello"],
  ]);
});

test("task reads and migrated status writes preserve Rails envelopes; other writes stay deferred", async () => {
  const calls = [];
  const taskWorker = createWorker(() => ({
    async listTasks(params) {
      calls.push(["listTasks", params]);
      return { tasks: [{ id: "10", title: "LP文言" }] };
    },
    async createTask(input) {
      calls.push(["createTask", input]);
      return { task: { id: "11", title: input.title, status: "pending" } };
    },
    async updateTask(id, input) {
      calls.push(["updateTask", id, input]);
      return { task: { id, title: input.title } };
    },
    async deleteTask(id) { calls.push(["deleteTask", id]); },
    async getTask(id) {
      calls.push(["getTask", id]);
      return { task: { id, title: "LP文言", related_documents: [] } };
    },
    async transitionTask(id, params) {
      calls.push(["transitionTask", id, params]);
      return { task: { id, title: "LP文言", status: params.status } };
    },
    async approveTask(id) {
      calls.push(["approveTask", id]);
      return { task: { id, title: "LP文言", status: "approved" } };
    },
    async partialApproveTask(id, sections) {
      calls.push(["partialApproveTask", id, sections]);
      return { task: { id, title: "LP文言", status: "revising", sections } };
    },
    async reviseTask(id, revisionNote) {
      calls.push(["reviseTask", id, revisionNote]);
      return { task: { id, title: "LP文言", status: "revising" } };
    },
  }));
  const headers = { authorization: `Bearer ${await token()}` };

  const list = await taskWorker.fetch(new Request(
    "https://worker.example/api/v1/tasks?today=true&incomplete=1&preview=home&preview_period=today&preview_sources[]=scheduled_today&preview_sources[]=chosen_today&selected_task_ids[]=42&limit=1",
    { headers },
  ), env);
  assert.equal(list.status, 200);
  assert.deepEqual(await list.json(), { tasks: [{ id: "10", title: "LP文言" }] });

  const todayFlag = await taskWorker.fetch(new Request("https://worker.example/api/v1/tasks?today=1", { headers }), env);
  assert.equal(todayFlag.status, 200);

  const invalidPreview = await taskWorker.fetch(new Request("https://worker.example/api/v1/tasks?preview=unknown&limit=abc", { headers }), env);
  assert.equal(invalidPreview.status, 200);

  const week = await taskWorker.fetch(new Request("https://worker.example/api/v1/tasks?preview=home&preview_period=week&limit=100", { headers }), env);
  assert.equal(week.status, 200);

  const response = await taskWorker.fetch(new Request("https://worker.example/api/v1/tasks/10", { headers }), env);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).task.id, "10");

  const transition = await taskWorker.fetch(new Request("https://worker.example/api/v1/tasks/10/transition", {
    method: "PATCH", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ status: "in_progress" }),
  }), env);
  assert.equal(transition.status, 200);
  const updateInput = { title: "更新後" };
  const write = await taskWorker.fetch(new Request("https://worker.example/api/v1/tasks/10", {
    method: "PATCH", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ task: updateInput }),
  }), env);
  assert.equal(write.status, 200);
  const destroy = await taskWorker.fetch(new Request("https://worker.example/api/v1/tasks/10", { method: "DELETE", headers }), env);
  assert.equal(destroy.status, 204);
  const createInput = { title: "新しいTask", source_memo_text: "メモ", delegation_type: "other", time_budget_minutes: 30 };
  const create = await taskWorker.fetch(new Request("https://worker.example/api/v1/tasks", {
    method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ task: createInput }),
  }), env);
  assert.equal(create.status, 201);
  const approve = await taskWorker.fetch(new Request("https://worker.example/api/v1/tasks/10/approve", { method: "POST", headers }), env);
  assert.equal(approve.status, 200);
  const partialSections = [{ heading: "詳細", status: "revising", revision_note: "根拠を追加" }];
  const partialApprove = await taskWorker.fetch(new Request("https://worker.example/api/v1/tasks/10/partial_approve", {
    method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ sections: partialSections }),
  }), env);
  assert.equal(partialApprove.status, 200);
  const revise = await taskWorker.fetch(new Request("https://worker.example/api/v1/tasks/10/revise", {
    method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ revision_note: "全体を修正" }),
  }), env);
  assert.equal(revise.status, 200);

  assert.deepEqual(calls, [
    ["listTasks", {
      today: true, status: undefined, incomplete: true, projectId: undefined, delegationType: undefined,
      q: undefined, preview: "home", previewPeriod: "today",
      previewSources: ["scheduled_today", "chosen_today"], selectedTaskIds: ["42"], limit: 1,
    }],
    ["listTasks", {
      today: false, status: undefined, incomplete: false, projectId: undefined, delegationType: undefined,
      q: undefined, preview: null, previewPeriod: "today",
      previewSources: [], selectedTaskIds: [], limit: undefined,
    }],
    ["listTasks", {
      today: false, status: undefined, incomplete: false, projectId: undefined, delegationType: undefined,
      q: undefined, preview: "unknown", previewPeriod: "today",
      previewSources: [], selectedTaskIds: [], limit: undefined,
    }],
    ["listTasks", {
      today: false, status: undefined, incomplete: false, projectId: undefined, delegationType: undefined,
      q: undefined, preview: "home", previewPeriod: "week",
      previewSources: [], selectedTaskIds: [], limit: 50,
    }],
    ["getTask", "10"],
    ["transitionTask", "10", { status: "in_progress", statusOptionId: undefined }],
    ["updateTask", "10", updateInput],
    ["deleteTask", "10"],
    ["createTask", createInput],
    ["approveTask", "10"],
    ["partialApproveTask", "10", partialSections],
    ["reviseTask", "10", "全体を修正"],
  ]);
});

test("task index treats blank params as absent and clamps oversized numeric limits", async () => {
  const calls = [];
  const taskWorker = createWorker(() => ({
    async listTasks(params) {
      calls.push(params);
      return { tasks: [] };
    },
  }));
  const headers = { authorization: `Bearer ${await token()}` };

  const blank = await taskWorker.fetch(new Request(
    "https://worker.example/api/v1/tasks?status=%20%20&delegation_type=%20&project_id=%20&q=%20%20",
    { headers },
  ), env);
  assert.equal(blank.status, 200);

  const oversized = await taskWorker.fetch(new Request(
    "https://worker.example/api/v1/tasks?limit=9007199254740993",
    { headers },
  ), env);
  assert.equal(oversized.status, 200);

  const huge = await taskWorker.fetch(new Request(
    "https://worker.example/api/v1/tasks?limit=999999999999999999999",
    { headers },
  ), env);
  assert.equal(huge.status, 200);

  assert.deepEqual(calls, [
    {
      today: false, status: undefined, incomplete: false, projectId: undefined, delegationType: undefined,
      q: undefined, preview: null, previewPeriod: "today",
      previewSources: [], selectedTaskIds: [], limit: undefined,
    },
    {
      today: false, status: undefined, incomplete: false, projectId: undefined, delegationType: undefined,
      q: undefined, preview: null, previewPeriod: "today",
      previewSources: [], selectedTaskIds: [], limit: 50,
    },
    {
      today: false, status: undefined, incomplete: false, projectId: undefined, delegationType: undefined,
      q: undefined, preview: null, previewPeriod: "today",
      previewSources: [], selectedTaskIds: [], limit: 50,
    },
  ]);
});

test("task index maps an inaccessible project filter to the Rails Japanese not-found contract", async () => {
  const { AccessibleProjectNotFoundError } = await import("../src/projects.ts");
  const taskWorker = createWorker(() => ({
    async listTasks() { throw new AccessibleProjectNotFoundError(); },
  }));
  const headers = { authorization: `Bearer ${await token()}` };
  const response = await taskWorker.fetch(new Request("https://worker.example/api/v1/tasks?project_id=99", { headers }), env);
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), {
    error: { code: "not_found", message: "プロジェクトが見つかりません。削除済みか、アクセス権がありません。" },
  });
});

test("task transition accepts a UTC deadline or null and rejects invalid dates before writing", async () => {
  const calls = [];
  const taskWorker = createWorker(() => ({
    async transitionTask(id, params) { calls.push(params); return {}; },
  }));
  const headers = { authorization: `Bearer ${await token()}`, "content-type": "application/json" };
  const send = scheduled_at => taskWorker.fetch(new Request("https://worker.example/api/v1/tasks/10/transition", {
    method: "PATCH", headers, body: JSON.stringify({ status: "pending", scheduled_at }),
  }), env);
  for (const date of ["2026-11-25T11:00:00.000Z", null]) {
    assert.equal((await send(date)).status, 200);
    assert.equal(calls.at(-1).scheduledAt, date);
  }
  for (const date of [false, "invalid", "2026-02-30T00:00:00.000Z"]) {
    assert.equal((await send(date)).status, 400);
  }
  assert.equal(calls.length, 2);
});

test("task transition maps Rails validation errors and requires status", async () => {
  const { TaskStatusInvalidError } = await import("../src/projects.ts");
  const taskWorker = createWorker(() => ({
    async transitionTask() { throw new TaskStatusInvalidError(); },
  }));
  const headers = { authorization: `Bearer ${await token()}`, "content-type": "application/json" };

  const missing = await taskWorker.fetch(new Request("https://worker.example/api/v1/tasks/10/transition", {
    method: "PATCH", headers, body: JSON.stringify({}),
  }), env);
  assert.equal(missing.status, 400);
  assert.equal((await missing.json()).error.code, "bad_request");

  const invalid = await taskWorker.fetch(new Request("https://worker.example/api/v1/tasks/10/transition", {
    method: "PATCH", headers, body: JSON.stringify({ status: "archived" }),
  }), env);
  assert.equal(invalid.status, 422);
  assert.deepEqual(await invalid.json(), {
    error: { code: "task_status_invalid", message: "指定されたステータスには変更できません" },
  });
});

test("task transition fails closed when the writer binding is absent", async () => {
  const headers = { authorization: `Bearer ${await token()}`, "content-type": "application/json" };
  const response = await worker.fetch(new Request("https://worker.example/api/v1/tasks/10/transition", {
    method: "PATCH", headers, body: JSON.stringify({ status: "in_progress" }),
  }), env);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), {
    error: { code: "service_unavailable", message: "Database service is unavailable" },
  });
});

test("task approval maps the Rails not-waiting-approval contract", async () => {
  const { TaskNotWaitingApprovalError } = await import("../src/projects.ts");
  const taskWorker = createWorker(() => ({
    async approveTask() { throw new TaskNotWaitingApprovalError(); },
  }));
  const headers = { authorization: `Bearer ${await token()}` };
  const response = await taskWorker.fetch(new Request("https://worker.example/api/v1/tasks/10/approve", {
    method: "POST", headers,
  }), env);
  assert.equal(response.status, 422);
  assert.deepEqual(await response.json(), {
    error: { code: "task_not_waiting_approval", message: "承認待ちのタスクだけ操作できます" },
  });
});

test("partial approval maps Rails section validation contracts", async () => {
  const { TaskRequestError, TaskSectionRevisionRequiredError } = await import("../src/projects.ts");
  const headers = { authorization: `Bearer ${await token()}`, "content-type": "application/json" };
  const badRequestWorker = createWorker(() => ({
    async partialApproveTask() { throw new TaskRequestError("sections must be an array"); },
  }));
  const badRequest = await badRequestWorker.fetch(new Request("https://worker.example/api/v1/tasks/10/partial_approve", {
    method: "POST", headers, body: JSON.stringify({ sections: {} }),
  }), env);
  assert.equal(badRequest.status, 400);
  assert.deepEqual(await badRequest.json(), {
    error: { code: "bad_request", message: "sections must be an array" },
  });

  const revisionRequiredWorker = createWorker(() => ({
    async partialApproveTask() { throw new TaskSectionRevisionRequiredError(); },
  }));
  const revisionRequired = await revisionRequiredWorker.fetch(new Request("https://worker.example/api/v1/tasks/10/partial_approve", {
    method: "POST", headers, body: JSON.stringify({ sections: [{ heading: "結論", status: "ok" }] }),
  }), env);
  assert.equal(revisionRequired.status, 422);
  assert.deepEqual(await revisionRequired.json(), {
    error: { code: "task_section_revision_required", message: "修正対象のセクションを1つ以上選んでください" },
  });
});

test("task revision maps the Rails blank-note contract", async () => {
  const { TaskRevisionNoteRequiredError } = await import("../src/projects.ts");
  const revisionWorker = createWorker(() => ({
    async reviseTask() { throw new TaskRevisionNoteRequiredError(); },
  }));
  const headers = { authorization: `Bearer ${await token()}`, "content-type": "application/json" };
  const response = await revisionWorker.fetch(new Request("https://worker.example/api/v1/tasks/10/revise", {
    method: "POST", headers, body: JSON.stringify({ revision_note: " " }),
  }), env);
  assert.equal(response.status, 422);
  assert.deepEqual(await response.json(), {
    error: { code: "task_revision_note_required", message: "revision_noteを入力してください" },
  });

  const { TaskRequestError } = await import("../src/projects.ts");
  const missingNoteWorker = createWorker(() => ({
    async reviseTask() { throw new TaskRequestError("param is missing or the value is empty: revision_note"); },
  }));
  const missing = await missingNoteWorker.fetch(new Request("https://worker.example/api/v1/tasks/10/revise", {
    method: "POST", headers, body: JSON.stringify({}),
  }), env);
  assert.equal(missing.status, 400);
  assert.deepEqual(await missing.json(), {
    error: { code: "bad_request", message: "param is missing or the value is empty: revision_note" },
  });
});

test("task creation maps validation failures to Rails envelopes", async () => {
  const { TaskValidationError } = await import("../src/projects.ts");
  const headers = { authorization: `Bearer ${await token()}`, "content-type": "application/json" };
  for (const [error, status, code] of [
    [new TaskValidationError("Title can't be blank", { title: ["can't be blank"] }), 422, "validation_failed"],
  ]) {
    const taskWorker = createWorker(() => ({ async createTask() { throw error; } }));
    const response = await taskWorker.fetch(new Request("https://worker.example/api/v1/tasks", {
      method: "POST", headers, body: JSON.stringify({ task: { title: "" } }),
    }), env);
    assert.equal(response.status, status);
    assert.equal((await response.json()).error.code, code);
  }
});

test("task show maps a missing task to the Rails not-found contract", async () => {
  const { TaskNotFoundError } = await import("../src/projects.ts");
  const taskWorker = createWorker(() => ({
    async getTask(id) { throw new TaskNotFoundError(id); },
  }));
  const headers = { authorization: `Bearer ${await token()}` };
  const response = await taskWorker.fetch(new Request("https://worker.example/api/v1/tasks/99", { headers }), env);
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), {
    error: { code: "not_found", message: "Couldn't find Task with 'id'=99" },
  });
});

test("inbox maps a missing project to the Rails not-found contract", async () => {
  const { ProjectNotFoundError } = await import("../src/projects.ts");
  const projectWorker = createWorker(() => ({
    async inbox() { throw new ProjectNotFoundError(); },
  }));
  const headers = { authorization: `Bearer ${await token()}` };
  const response = await projectWorker.fetch(new Request("https://worker.example/api/v1/projects/99/inbox", { headers }), env);
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: { code: "not_found", message: "Project not found" } });
});

test("project routes reject bad input before touching the database", async () => {
  const projectWorker = createWorker(() => { throw new Error("must not connect"); });
  const headers = { authorization: `Bearer ${await token()}` };

  const malformedId = await projectWorker.fetch(new Request("https://worker.example/api/v1/projects/not-a-number", { headers }), env);
  assert.equal(malformedId.status, 404);

  const malformedCursor = await projectWorker.fetch(new Request("https://worker.example/api/v1/projects/1/tasks?cursor=bad", { headers }), env);
  assert.equal(malformedCursor.status, 400);
  assert.deepEqual(await malformedCursor.json(), { error: { code: "bad_request", message: "Invalid cursor" } });
});

test("project routes keep Rails limit parsing and do not mislabel internal failures as auth failures", async () => {
  let received;
  const projectWorker = createWorker(() => ({
    async list(params) { received = params; return { projects: [] }; },
    async show() { throw new Error("unexpected"); },
    async tasks() { throw new Error("unexpected"); },
  }));
  const headers = { authorization: `Bearer ${await token()}` };

  const list = await projectWorker.fetch(new Request("https://worker.example/api/v1/projects?limit=2invalid", { headers }), env);
  assert.equal(list.status, 200);
  assert.deepEqual(received, { q: undefined, limit: undefined });

  const failed = await projectWorker.fetch(new Request("https://worker.example/api/v1/projects/1", { headers }), env);
  assert.equal(failed.status, 500);
  assert.deepEqual(await failed.json(), { error: { code: "internal_error", message: "Internal Server Error" } });
});

test("project task cursor round-trips over HTTP and blank filters stay absent", async () => {
  const cursor = Buffer.from(JSON.stringify(["2026-09-10T00:00:00.123456Z", "10"])).toString("base64url");
  const received = [];
  const projectWorker = createWorker(() => ({
    async tasks(_id, params) {
      received.push(params);
      return { project: { id: "1", name: "Project" }, status_options: [], tasks: [], next_cursor: received.length === 1 ? cursor : null };
    },
  }));
  const headers = { authorization: `Bearer ${await token()}` };

  const first = await projectWorker.fetch(new Request(
    "https://worker.example/api/v1/projects/1/tasks?limit=2&status=%20&status_option_id=%20&delegation_type=%20",
    { headers },
  ), env);
  const nextCursor = (await first.json()).next_cursor;
  const second = await projectWorker.fetch(new Request(
    `https://worker.example/api/v1/projects/1/tasks?limit=2&cursor=${encodeURIComponent(nextCursor)}`,
    { headers },
  ), env);

  assert.equal(second.status, 200);
  assert.deepEqual(received, [
    { status: undefined, statusOptionId: undefined, delegationType: undefined, limit: 2, cursor: undefined, story: false },
    { status: undefined, statusOptionId: undefined, delegationType: undefined, limit: 2, cursor: { timestamp: "2026-09-10T00:00:00.123456Z", id: "10" }, story: false },
  ]);
});

test("document show, markdown, and me profile/full routes authenticate", async () => {
  const calls = [];
  const documentWorker = createWorker(() => ({
    async list() { throw new Error("unexpected"); },
    async show() { throw new Error("unexpected"); },
    async tasks() { throw new Error("unexpected"); },
    async inbox() { throw new Error("unexpected"); },
    async listDocuments(params) {
      calls.push(["listDocuments", params]);
      return { documents: [{ id: "20", title: "Document" }], next_cursor: null };
    },
    async getDocument(id) {
      calls.push(["getDocument", id]);
      return { document: { id, title: "Document", body: "excerpt" } };
    },
    async getDocumentMarkdown(id) {
      calls.push(["getDocumentMarkdown", id]);
      return { markdown: "---\nrenote_type: \"document\"\n---\n", filename: `document-${id}.md` };
    },
    async getDocumentLinkIndex() {
      calls.push(["getDocumentLinkIndex"]);
      return { documents: [{ id: "20", title: "Document", path: null }], truncated: false };
    },
    async createDocument(input) {
      calls.push(["createDocument", input]);
      return { document: { id: "21", title: input.title, body: input.excerpt ?? "" } };
    },
    async updateDocument(id, input) {
      calls.push(["updateDocument", id, input]);
      return { document: { id, title: input.title, body: input.excerpt ?? "" } };
    },
    async deleteDocument(id) {
      calls.push(["deleteDocument", id]);
    },
    async publishDocument(id) {
      calls.push(["publishDocument", id]);
      return { document: { id, publication_status: "published", slug: "renote-post-20" }, public_url: "/p/renote-post-20" };
    },
    async getMeLite() {
      calls.push(["getMeLite"]);
      return { user: { avatar_url: null, initials: "RN" } };
    },
    async getMeProfile() {
      calls.push(["getMeProfile"]);
      return { user: { id: "7", email: "ren@example.com", initials: "RN" } };
    },
    async getMeFull(range) {
      calls.push(["getMeFull", range]);
      return { user: { id: "7" }, range: range ?? "30d", streak: 0, instruments: {}, heatmap: [], recent_flights: [], timeline: [], channel_distribution: [], pinned_channels: [], ai_balance: { you: { value: 0, percentage: 0 }, ai: { value: 0, percentage: 0 } } };
    },
  }));
  const headers = { authorization: `Bearer ${await token()}` };

  const created = await documentWorker.fetch(new Request("https://worker.example/api/v1/documents", {
    method: "POST", headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ document: { title: "新規メモ", excerpt: "要点" } }),
  }), env);
  assert.equal(created.status, 201);
  assert.equal((await created.json()).document.id, "21");

  const updated = await documentWorker.fetch(new Request("https://worker.example/api/v1/documents/20", {
    method: "PATCH", headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ document: { title: "更新メモ", excerpt: "更新要点" } }),
  }), env);
  assert.equal(updated.status, 200);
  assert.equal((await updated.json()).document.title, "更新メモ");

  const deleted = await documentWorker.fetch(new Request("https://worker.example/api/v1/documents/20", {
    method: "DELETE", headers,
  }), env);
  assert.equal(deleted.status, 204);
  assert.equal(await deleted.text(), "");

  const published = await documentWorker.fetch(new Request("https://worker.example/api/v1/documents/20/publish", {
    method: "POST", headers,
  }), env);
  assert.equal(published.status, 200);
  assert.equal((await published.json()).public_url, "/p/renote-post-20");

  const list = await documentWorker.fetch(new Request("https://worker.example/api/v1/documents?q=ワークフロー&type=draft&document_kind=post&project_id=1&closed=only&limit=2", { headers }), env);
  assert.equal(list.status, 200);
  assert.deepEqual(await list.json(), { documents: [{ id: "20", title: "Document" }], next_cursor: null });

  const unpaged = await documentWorker.fetch(new Request("https://worker.example/api/v1/documents?q=note", { headers }), env);
  assert.equal(unpaged.status, 200);

  const liteTrue = await documentWorker.fetch(new Request("https://worker.example/api/v1/me?lite=true", { headers }), env);
  assert.equal(liteTrue.status, 200);
  const liteOne = await documentWorker.fetch(new Request("https://worker.example/api/v1/me?lite=1", { headers }), env);
  assert.equal(liteOne.status, 200);
  assert.deepEqual(await liteOne.json(), { user: { avatar_url: null, initials: "RN" } });

  const show = await documentWorker.fetch(new Request("https://worker.example/api/v1/documents/20", { headers }), env);
  assert.equal(show.status, 200);
  assert.equal((await show.json()).document.id, "20");

  const profile = await documentWorker.fetch(new Request("https://worker.example/api/v1/me?profile=true", { headers }), env);
  assert.equal(profile.status, 200);

  const fullMe = await documentWorker.fetch(new Request("https://worker.example/api/v1/me?range=7d", { headers }), env);
  assert.equal(fullMe.status, 200);
  assert.equal((await fullMe.json()).range, "7d");

  const markdown = await documentWorker.fetch(new Request("https://worker.example/api/v1/documents/20/markdown", { headers }), env);
  assert.equal(markdown.status, 200);
  assert.equal((await markdown.json()).filename, "document-20.md");
  const markdownWrite = await documentWorker.fetch(new Request("https://worker.example/api/v1/documents/20/markdown", { method: "POST", headers }), env);
  assert.equal(markdownWrite.status, 404);

  const linkIndex = await documentWorker.fetch(new Request("https://worker.example/api/v1/documents/link_index", { headers }), env);
  assert.equal(linkIndex.status, 200);
  assert.deepEqual((await linkIndex.json()).documents, [{ id: "20", title: "Document", path: null }]);
  const linkIndexWrite = await documentWorker.fetch(new Request("https://worker.example/api/v1/documents/link_index", { method: "POST", headers }), env);
  assert.equal(linkIndexWrite.status, 404);

  assert.deepEqual(calls, [
    ["createDocument", { title: "新規メモ", excerpt: "要点" }],
    ["updateDocument", "20", { title: "更新メモ", excerpt: "更新要点" }],
    ["deleteDocument", "20"],
    ["publishDocument", "20"],
    ["listDocuments", {
      q: "ワークフロー", type: "draft", documentKind: "post", projectId: "1",
      closed: "only", shipOn: undefined, limit: 2, cursor: undefined, paginate: true,
    }],
    ["listDocuments", {
      q: "note", type: undefined, documentKind: undefined, projectId: undefined,
      closed: undefined, shipOn: undefined, limit: undefined, cursor: undefined, paginate: false,
    }],
    ["getMeLite"],
    ["getMeLite"],
    ["getDocument", "20"],
    ["getMeProfile"],
    ["getMeFull", "7d"],
    ["getDocumentMarkdown", "20"],
    ["getDocumentLinkIndex"],
  ]);
});

test("document routes reject a bad cursor and a non-owned project id before listing", async () => {
  const { OwnedProjectNotFoundError } = await import("../src/projects.ts");
  const documentWorker = createWorker(() => ({
    async list() { throw new Error("must not list projects"); },
    async show() { throw new Error("must not show"); },
    async tasks() { throw new Error("must not read tasks"); },
    async listDocuments() { throw new OwnedProjectNotFoundError("99"); },
    async getMeLite() { throw new Error("must not read me"); },
  }));
  const headers = { authorization: `Bearer ${await token()}` };

  const malformedCursor = await documentWorker.fetch(new Request("https://worker.example/api/v1/documents?cursor=bad", { headers }), env);
  assert.equal(malformedCursor.status, 400);
  assert.deepEqual(await malformedCursor.json(), { error: { code: "bad_request", message: "Invalid cursor" } });

  const missingProject = await documentWorker.fetch(new Request("https://worker.example/api/v1/documents?project_id=99", { headers }), env);
  assert.equal(missingProject.status, 404);
  assert.deepEqual(await missingProject.json(), {
    error: { code: "not_found", message: "Couldn't find Project with 'id'=99" },
  });

  const malformedProject = await documentWorker.fetch(new Request("https://worker.example/api/v1/documents?project_id=not-a-number", { headers }), env);
  assert.equal(malformedProject.status, 404);
  assert.deepEqual(await malformedProject.json(), {
    error: { code: "not_found", message: "Couldn't find Project with 'id'=not-a-number" },
  });
});

test("document cursor round-trips over HTTP and blank project id stays unfiltered", async () => {
  const cursor = Buffer.from(JSON.stringify(["2026-09-10T00:00:00.123456Z", "20"])).toString("base64url");
  const received = [];
  const documentWorker = createWorker(() => ({
    async listDocuments(params) {
      received.push(params);
      return { documents: [], next_cursor: received.length === 1 ? cursor : null };
    },
  }));
  const headers = { authorization: `Bearer ${await token()}` };

  const first = await documentWorker.fetch(new Request(
    "https://worker.example/api/v1/documents?limit=2&project_id=%20",
    { headers },
  ), env);
  const nextCursor = (await first.json()).next_cursor;
  const second = await documentWorker.fetch(new Request(
    `https://worker.example/api/v1/documents?limit=2&cursor=${encodeURIComponent(nextCursor)}`,
    { headers },
  ), env);

  assert.equal(second.status, 200);
  assert.deepEqual(received, [
    { q: undefined, type: undefined, documentKind: undefined, projectId: undefined, closed: undefined, shipOn: undefined, limit: 2, cursor: undefined, paginate: true },
    { q: undefined, type: undefined, documentKind: undefined, projectId: undefined, closed: undefined, shipOn: undefined, limit: 2, cursor: { timestamp: "2026-09-10T00:00:00.123456Z", id: "20" }, paginate: true },
  ]);
});

test("document creation requires authentication and maps Rails request and validation errors", async () => {
  const { DocumentValidationError } = await import("../src/projects.ts");
  const headers = { authorization: `Bearer ${await token()}`, "content-type": "application/json" };
  const documentWorker = createWorker(() => ({
    async createDocument() {
      throw new DocumentValidationError("Title can't be blank", { title: ["can't be blank"] });
    },
  }));

  const unauthorized = await documentWorker.fetch(new Request("https://worker.example/api/v1/documents", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ document: { title: "メモ" } }),
  }), env);
  assert.equal(unauthorized.status, 401);

  const missing = await documentWorker.fetch(new Request("https://worker.example/api/v1/documents", {
    method: "POST", headers, body: JSON.stringify({}),
  }), env);
  assert.equal(missing.status, 400);
  assert.deepEqual(await missing.json(), { error: { code: "bad_request", message: "param is missing or the value is empty: document" } });

  const invalid = await documentWorker.fetch(new Request("https://worker.example/api/v1/documents", {
    method: "POST", headers, body: JSON.stringify({ document: { title: "" } }),
  }), env);
  assert.equal(invalid.status, 422);
  assert.deepEqual(await invalid.json(), {
    error: { code: "validation_failed", message: "Title can't be blank", details: { title: ["can't be blank"] } },
  });
});

test("an authenticated but unprovisioned user receives the Rails unauthorized contract", async () => {
  const projectWorker = createWorker(() => { throw new UserNotProvisionedError(); });
  const headers = { authorization: `Bearer ${await token()}` };
  for (const path of ["/api/v1/projects", "/api/v1/projects/1/inbox", "/api/v1/inbox", "/api/v1/documents", "/api/v1/documents/20/markdown", "/api/v1/tasks", "/api/v1/tasks/10", "/api/v1/me?lite=1"]) {
    const response = await projectWorker.fetch(new Request(`https://worker.example${path}`, { headers }), env);
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: { code: "unauthorized", message: "認証が必要です" } });
  }
});

test("CORS uses exact origin matching", async () => {
  const allowed = await worker.fetch(new Request("https://worker.example/up", {
    headers: { origin: "https://app.example.com" },
  }), env);
  assert.equal(allowed.headers.get("access-control-allow-origin"), "https://app.example.com");
  assert.equal(allowed.headers.get("access-control-expose-headers"), "X-ReNote-Runtime, Retry-After, Idempotent-Replayed");
  assert.equal(allowed.headers.get("x-renote-runtime"), "workers");
  assert.equal(allowed.headers.get("timing-allow-origin"), "https://app.example.com");
  assert.match(allowed.headers.get("server-timing"), /^app;dur=\d+(?:\.\d{1,2})?$/);

  const rejected = await worker.fetch(new Request("https://worker.example/up", {
    headers: { origin: "https://app.example.com.evil.test" },
  }), env);
  assert.equal(rejected.headers.get("access-control-allow-origin"), null);
  assert.equal(rejected.headers.get("access-control-expose-headers"), null);
  assert.equal(rejected.headers.get("x-renote-runtime"), "workers");
  assert.equal(rejected.headers.get("timing-allow-origin"), null);
  assert.match(rejected.headers.get("server-timing"), /^app;dur=\d+(?:\.\d{1,2})?$/);
});

test("server timing covers internal error responses", async () => {
  const failingWorker = createWorker(() => { throw new Error("database failed"); });
  const response = await failingWorker.fetch(new Request("https://worker.example/api/v1/projects", {
    headers: { authorization: `Bearer ${await token()}` },
  }), env);

  assert.equal(response.status, 500);
  assert.match(response.headers.get("server-timing"), /^app;dur=\d+(?:\.\d{1,2})?$/);
});

test("runtime marker identifies Workers across success and error responses", async () => {
  const responses = await Promise.all([
    worker.fetch(new Request("https://worker.example/up"), env),
    worker.fetch(new Request("https://worker.example/api/v1/projects"), env),
    worker.fetch(new Request("https://worker.example/api/v1/not-migrated"), env),
  ]);

  assert.deepEqual(responses.map((response) => response.status), [200, 401, 404]);
  assert.deepEqual(responses.map((response) => response.headers.get("x-renote-runtime")), ["workers", "workers", "workers"]);
});

test("preflight rejects an unlisted origin", async () => {
  const response = await worker.fetch(new Request("https://worker.example/api/v1/health", {
    method: "OPTIONS",
    headers: { origin: "https://evil.test" },
  }), env);
  assert.equal(response.status, 403);
});

test("security headers cover success, error, and preflight responses", async () => {
  const allowedOrigin = { origin: "https://app.example.com" };
  const failingWorker = createWorker(() => { throw new Error("database failed"); });
  const responses = await Promise.all([
    worker.fetch(new Request("https://worker.example/up"), env),
    worker.fetch(new Request("https://worker.example/api/v1/projects"), env),
    worker.fetch(new Request("https://worker.example/api/v1/not-migrated"), env),
    worker.fetch(new Request("https://worker.example/api/v1/health", { method: "OPTIONS", headers: allowedOrigin }), env),
    failingWorker.fetch(new Request("https://worker.example/api/v1/projects", {
      headers: { authorization: `Bearer ${await token()}` },
    }), env),
  ]);

  assert.deepEqual(responses.map((response) => response.status), [200, 401, 404, 204, 500]);
  for (const response of responses) {
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.equal(response.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
    assert.equal(response.headers.get("x-frame-options"), "DENY");
  }
});

test("migration session verifies an authenticated Supabase token", async () => {
  const response = await worker.fetch(new Request("https://worker.example/api/v1/_migration/session", {
    headers: { authorization: `Bearer ${await token()}` },
  }), env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { session: { subject, role: "authenticated" } });
});

test("migration session rejects missing and invalid claims", async () => {
  const missing = await worker.fetch(new Request("https://worker.example/api/v1/_migration/session"), env);
  assert.equal(missing.status, 401);

  const wrongRole = await worker.fetch(new Request("https://worker.example/api/v1/_migration/session", {
    headers: { authorization: `Bearer ${await token({ role: "service_role" })}` },
  }), env);
  assert.equal(wrongRole.status, 401);
  assert.deepEqual(await wrongRole.json(), { error: { code: "unauthorized", message: "認証が必要です" } });

  const badSignature = await new SignJWT({ role: "authenticated" })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(subject)
    .setIssuer(issuer)
    .setAudience("authenticated")
    .setExpirationTime("5m")
    .sign(new TextEncoder().encode("a-different-secret-with-enough-entropy"));
  const invalid = await worker.fetch(new Request("https://worker.example/api/v1/_migration/session", {
    headers: { authorization: `Bearer ${badSignature}` },
  }), env);
  assert.equal(invalid.status, 401);
});

test("migration session rejects expired tokens", async () => {
  const expired = await new SignJWT({ role: "authenticated" })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(subject)
    .setIssuer(issuer)
    .setAudience("authenticated")
    .setExpirationTime(1)
    .sign(new TextEncoder().encode(secret));
  const response = await worker.fetch(new Request("https://worker.example/api/v1/_migration/session", {
    headers: { authorization: `Bearer ${expired}` },
  }), env);
  assert.equal(response.status, 401);
});

test("HS256 requires an explicitly configured secret", async () => {
  const response = await worker.fetch(new Request("https://worker.example/api/v1/_migration/session", {
    headers: { authorization: `Bearer ${await token()}` },
  }), { SUPABASE_URL: env.SUPABASE_URL });
  assert.equal(response.status, 401);
});

test("Task document routes dispatch create, link, and unlink writes", async () => {
  const calls = [];
  const taskWorker = createWorker(() => ({
    async createTaskDocument(id, input) { calls.push(["create", id, input]); return { document: { id: "20" }, task: { id } }; },
    async linkTaskDocument(id, documentId) { calls.push(["link", id, documentId]); return { task: { id } }; },
    async unlinkTaskDocument(id, documentId) { calls.push(["unlink", id, documentId]); return { task: { id } }; },
  }));
  const authorization = `Bearer ${await token()}`;
  const jsonHeaders = { authorization, "content-type": "application/json" };
  assert.equal((await taskWorker.fetch(new Request("https://worker.example/api/v1/tasks/10/create_document", { method: "POST", headers: jsonHeaders, body: JSON.stringify({ document: { title: "成果" } }) }), env)).status, 201);
  assert.equal((await taskWorker.fetch(new Request("https://worker.example/api/v1/tasks/10/link_document", { method: "POST", headers: jsonHeaders, body: JSON.stringify({ document_id: "20" }) }), env)).status, 200);
  assert.equal((await taskWorker.fetch(new Request("https://worker.example/api/v1/tasks/10/unlink_document?document_id=20", { method: "DELETE", headers: { authorization } }), env)).status, 200);
  assert.deepEqual(calls, [["create", "10", { title: "成果" }], ["link", "10", "20"], ["unlink", "10", "20"]]);
});

test("JWKS transport failures return service unavailable", async (context) => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ error: "unavailable" }), {
    status: 503,
    headers: { "content-type": "application/json" },
  });
  context.after(() => { globalThis.fetch = originalFetch; });

  const localIssuer = "https://unavailable.supabase.test/auth/v1";
  const { privateKey } = await generateKeyPair("RS256");
  const signed = await new SignJWT({ role: "authenticated" })
    .setProtectedHeader({ alg: "RS256", kid: "unavailable-key" })
    .setSubject(subject)
    .setIssuer(localIssuer)
    .setAudience("authenticated")
    .setExpirationTime("5m")
    .sign(privateKey);

  const response = await worker.fetch(new Request("https://worker.example/api/v1/_migration/session", {
    headers: { authorization: `Bearer ${signed}` },
  }), { SUPABASE_URL: "https://unavailable.supabase.test" });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), {
    error: { code: "service_unavailable", message: "Authentication service is unavailable" },
  });
});

test("existing Project PATCH carries boolean completion and returns completion metadata", async () => {
  const calls = [];
  const projectWorker = createWorker(() => ({ async updateProject(id, input) {
    calls.push({ id, input });
    return { project: { id, completed_at: input.completed ? "2026-11-22T10:00:00Z" : null } };
  } }));
  const headers = { authorization: `Bearer ${await token()}`, "content-type": "application/json" };
  for (const completed of [true, false]) {
    const response = await projectWorker.fetch(new Request("https://worker.example/api/v1/projects/1", {
      method: "PATCH", headers, body: JSON.stringify({ project: { completed } }),
    }), env);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).project.completed_at, completed ? "2026-11-22T10:00:00Z" : null);
  }
  assert.deepEqual(calls, [true, false].map(completed => ({ id: "1", input: { completed } })));
  const anonymous = await projectWorker.fetch(new Request("https://worker.example/api/v1/projects/1", {
    method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ project: { completed: true } }),
  }), env);
  assert.equal(anonymous.status, 401);
  assert.equal(calls.length, 2);
});

test("calendar sharing requires authentication and handles invite and member operations", async () => {
  const calls = [];
  const app = createWorker(() => ({
    async shareCalendar(op) { calls.push(op); return {}; },
  }));
  const auth = { authorization: `Bearer ${await token()}` };
  const list = "calendar/lists/7";
  const invite = "calendar-list-invites/abc";
  for (const [method, path, action] of [
    ["GET", list + "/invite", "invite"], ["POST", list + "/invite", "create"], ["DELETE", list + "/invite", "revoke"],
    ["GET", list + "/members", "members"], ["DELETE", list + "/members/8", "remove"],
    ["GET", invite, "preview"], ["POST", invite + "/join", "join"],
  ]) {
    const url = "https://worker.example/api/v1/" + path;
    assert.equal((await app.fetch(new Request(url, { method }), env)).status, 401);
    const response = await app.fetch(new Request(url, { method, headers: auth }), env);
    assert.equal(response.status, action === "create" ? 201 : 200);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.equal(calls.at(-1).action, action);
  }
  assert.equal(calls.length, 7);
});

test("journal POST forwards a bounded idempotency key and the input fingerprint", async () => {
  const path = "/api/v1/journal_entries";
  const input = { entry_date: "2026-01-07", mode: "inner", body: "sample" };
  const { requestFingerprint, IDEMPOTENCY_KEY_MAX_LENGTH } = await import("../src/idempotency.ts");
  const api = createWorker(() => ({
    async createJournalEntryIdempotent(key, request, payload) {
      assert.equal(key, "retry");
      assert.deepEqual(request, { method: "POST", path, fingerprint: requestFingerprint(input) });
      assert.deepEqual(payload, input);
      return Response.json({}, { status: 201, headers: { "Idempotent-Replayed": "true" } });
    },
  }));
  const post = async key => api.fetch(new Request("https://worker.example" + path, {
    method: "POST", headers: { authorization: `Bearer ${await token()}`, "content-type": "application/json", "Idempotency-Key": key },
    body: JSON.stringify({ journal_entry: input }),
  }), env);
  assert.equal((await post("retry")).headers.get("Idempotent-Replayed"), "true");
  assert.equal((await post("x".repeat(IDEMPOTENCY_KEY_MAX_LENGTH + 1))).status, 400);
});

test("journal review requires authentication and validates the period before reading", async () => {
  const worker = createWorker(() => ({ async journalReview({ from, to, period }) { return { journal_review: { from, to, period } }; } }));
  const url = "https://worker.example/api/v1/journal_review";
  const headers = { authorization: `Bearer ${await token()}` };
  assert.equal((await worker.fetch(new Request(url), env)).status, 401);
  assert.equal((await worker.fetch(new Request(url + "?period=invalid", { headers }), env)).status, 400);
  const response = await worker.fetch(new Request(url + "?period=month&anchor=2024-02-12", { headers }), env);
  assert.deepEqual(await response.json(), { journal_review: { period: "month", from: "2024-02-01", to: "2024-02-29" } });
});

test("global search authenticates before validation and uses the read quota", async () => {
  const worker = createWorker(() => ({ async search(params) { return params; } }));
  const url = "https://worker.example/api/v1/search";
  const headers = { authorization: `Bearer ${await token()}` };
  assert.equal((await worker.fetch(new Request(url), env)).status, 401);
  for (const query of ["", "q=%20", "q=" + "語".repeat(101), "q=x&types=other", "q=x&types=", "q=x&limit=0", "q=x&limit=21"]) {
    assert.equal((await worker.fetch(new Request(url + "?" + query, { headers }), env)).status, 400);
  }
  const request = new Request(url + "?q=%20note%20&types=event,journal&limit=20&document_kind=knowledge", { headers });
  const response = await worker.fetch(request, env);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await response.json(), { q: "note", types: ["event","journal"], limit: 20, knowledgeOnly: true });
  const limited = await worker.fetch(request, { ...env, RATE_LIMIT_API: { limit: async () => ({ success: false }) } });
  assert.equal(limited.status, 429);
});

test("revision routes require a browser and keep errors and results private", async () => {
  const { DocumentConflictError, DocumentNotFoundError } = await import("../src/documents.ts");
  const worker = createWorker(() => ({
    async getDocumentRevisions(id, revisionId) {
      if (id === "2") throw new DocumentNotFoundError(id);
      return revisionId ? { revision: { id: revisionId } } : { revisions: [] };
    },
    async restoreDocumentRevision(id, revisionId, expected) {
      if (expected !== "current") throw new DocumentConflictError();
      return { document: { id } };
    },
  }));
  const url = "https://worker.example/api/v1/documents/1/revisions";
  const fetch = (path, jwt, body) => worker.fetch(new Request(path, {
    method: body ? "POST" : "GET", headers: {authorization: "Bearer " + jwt}, body: body && JSON.stringify(body),
  }), env);
  const browser = await token();
  for (const [suffix, body] of [["",undefined],["/3",undefined],["/3/restore",{expected_updated_at:"current"}]]) {
    assert.equal((await fetch(url+suffix, await token({client_id:"example"}), body)).status, 401);
    const response = await fetch(url+suffix, browser, body);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
  }
  assert.equal((await fetch(url.replace("/1/","/2/"), browser)).status, 404);
  const stale = await fetch(url+"/3/restore", browser, {expected_updated_at:"old"});
  assert.equal(stale.status, 409);
  assert.equal(stale.headers.get("cache-control"), "private, no-store");
});

test("focus completion accepts empty bodies and optional notes and routes timeline actions", async () => {
  const calls = [];
  const worker = createWorker(() => ({
    async transitionFocusSession(id, action, note) { calls.push([id, action, note]); return {}; },
    async listChannelFocusLogs(slug) { calls.push([slug]); return { data: [] }; },
    async hideChannelFocusLog(slug, id) { calls.push([slug, id]); },
  }));
  const headers = { authorization: `Bearer ${await token()}` };
  const send = (path, method, body) => worker.fetch(new Request("https://worker.example/api/v1/" + path, { method, headers, body }), env);
  for (const body of ["", '{"completion_note":"Done"}']) assert.equal((await send("focus_sessions/1/complete", "PATCH", body)).status, 200);
  assert.equal((await send("focus_sessions/1/complete", "PATCH", "{")).status, 400);
  assert.equal((await send("channels/room/focus_logs", "GET")).status, 200);
  assert.equal((await send("channels/room/focus_logs/1", "DELETE")).status, 204);
  assert.deepEqual(calls, [["1", "complete", undefined], ["1", "complete", "Done"], ["room"], ["room", "1"]]);
});

test("project timeline authenticates and dispatches only its dedicated GET route", async () => {
  let calls=0;
  const timelineWorker=createWorker(async()=>({timeline:async()=>{calls+=1;return {projects:[],tasks:[],truncated:false};}}));
  const url="https://worker.example/api/v1/projects/timeline";
  assert.equal((await timelineWorker.fetch(new Request(url),env)).status,401);
  assert.equal(calls,0);
  const response=await timelineWorker.fetch(new Request(url,{headers:{authorization:`Bearer ${await token()}`}}),env);
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{projects:[],tasks:[],truncated:false});
  for(const method of ["POST","PATCH","DELETE"]) assert.equal((await timelineWorker.fetch(new Request(url,{method,headers:{authorization:`Bearer ${await token()}`}}),env)).status,404);
  assert.equal(calls,1);
});

test("bounded mobile reads pass typed scopes, reject invalid cursors, and preserve the weekly range", async () => {
  const seen = [];
  const mobile = createWorker(() => ({
    async tasks(id, params) { seen.push({ id, ...params }); return { tasks: [] }; },
    async listMemos(params) { seen.push(params); return { memos: [] }; },
    async listJournalEntries(params) { seen.push(params); return { journal_entry_counts: {} }; },
  }));
  const headers = { authorization: `Bearer ${await token()}` };
  const read = path => mobile.fetch(new Request("https://worker.example/api/v1/" + path, { headers }), env);
  const timestamp = "2026-12-21T01:02:03.123456Z";
  const cursor = btoa(JSON.stringify([timestamp, "42"])).replace(/=+$/, "");
  assert.equal((await read("memos?cursor=bad")).status, 400);
  assert.equal((await read("projects/1/tasks?scope=next&cursor=" + cursor)).status, 400);
  assert.equal(seen.length, 0);
  assert.equal((await read("memos?scope=quick&q=test&limit=90&cursor=" + cursor)).status, 200);
  assert.deepEqual(seen.pop(), { quick: true, q: "test", limit: 50, cursor: { timestamp, id: "42" } });
  for (const scope of ["active", "next", "references"]) {
    assert.equal((await read("projects/1/tasks?limit=20&scope=" + scope)).status, 200);
    assert.equal(seen.pop().scope, scope);
  }
  assert.equal((await read("journal_entries?summary=counts&from=2026-12-27&to=2027-01-02")).status, 200);
  assert.deepEqual(seen.pop(), { summary: "counts", from: "2026-12-27", to: "2027-01-02" });
});

test("memo search authenticates before reading private terms and returns owner-scoped pages", async () => {
  const seen = [];
  const worker = createWorker(() => ({
    async listMemos(options) { seen.push(options); return { memos: [] }; },
  }));
  const headers = { authorization: `Bearer ${await token()}`, "content-type": "application/json" };
  const search = (body, auth = headers) => worker.fetch(new Request("https://worker.example/api/v1/memos/search",
    { method: "POST", headers: auth, body: JSON.stringify(body) }), env);
  assert.equal((await search({}, {})).status, 401);
  for (const body of [{}, { q: " " }, { q: 42 }, { q: "x", cursor: "bad" }, { q: "x".repeat(4097) }]) {
    assert.equal((await search(body)).status, 400);
  }
  assert.equal(seen.length, 0);
  const timestamp = "2026-12-21T01:02:03.123456Z";
  const cursor = btoa(JSON.stringify([timestamp, "42"])).replace(/=+$/, "");
  const result = await search({ q: " 非公開語 ", cursor });
  assert.equal(result.status, 200);
  assert.match(result.headers.get("cache-control"), /private.*no-store/);
  assert.deepEqual(seen.pop(), { quick: true, q: "非公開語", limit: 50, cursor: { timestamp, id: "42" } });
  assert.ok(!(await result.text()).includes("非公開語"));
  await worker.fetch(new Request("https://worker.example/api/v1/memos", { headers }), env);
  assert.equal(seen.pop().limit, undefined);
});
