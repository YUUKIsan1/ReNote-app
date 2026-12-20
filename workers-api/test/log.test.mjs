import assert from "node:assert/strict";
import test from "node:test";
import { logUnhandledError, logUpstreamError } from "../src/log.ts";
import { deleteAuthUser, AuthUserDeletionError } from "../src/account-writes.ts";

function captureErrorLog(run) {
  const entries = [];
  const original = console.error;
  console.error = (...args) => entries.push(args);
  return Promise.resolve()
    .then(run)
    .then((result) => ({ entries, result }))
    .finally(() => { console.error = original; });
}

test("logUnhandledError keeps schema-level fields and drops user data", async () => {
  const pgError = Object.assign(new Error("duplicate key value violates unique constraint \"users_email_key\""), {
    code: "23505",
    constraint: "users_email_key",
    table: "users",
    detail: "Key (email)=(victim@example.com) already exists.",
    routine: "_bt_check_unique",
  });
  const { entries } = await captureErrorLog(() => logUnhandledError("account rejoin", pgError));
  const serialized = JSON.stringify(entries);
  assert.match(serialized, /23505/);
  assert.match(serialized, /users_email_key/);
  assert.match(serialized, /account rejoin/);
  assert.ok(!serialized.includes("victim@example.com"), "email must not reach the log");
  assert.ok(!serialized.includes("Key (email)"), "PG detail must not reach the log");
  assert.ok(!serialized.includes("duplicate key value"), "error message must not reach the log");
});

test("logUnhandledError drops tokens and payloads in network error messages", async () => {
  const fetchError = new TypeError("fetch failed: Bearer secret-token-abc123 to https://example.com/admin/users");
  const { entries } = await captureErrorLog(() => logUnhandledError("auth user deletion", fetchError));
  const serialized = JSON.stringify(entries);
  assert.match(serialized, /TypeError/);
  assert.ok(!serialized.includes("secret-token-abc123"), "tokens must not reach the log");
  assert.ok(!serialized.includes("fetch failed"), "error message must not reach the log");
});

test("deleteAuthUser logs only the status of a failed upstream response", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('{"msg":"user victim@example.com not deletable","email":"victim@example.com"}', { status: 500 });
  const env = { SUPABASE_URL: "https://example.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "key" };
  const { entries } = await captureErrorLog(async () => {
    await assert.rejects(() => deleteAuthUser(env, "2f1cc6e1-8f0b-4db9-929f-511e157fe821"), AuthUserDeletionError);
  }).finally(() => { globalThis.fetch = originalFetch; });
  const serialized = JSON.stringify(entries);
  assert.match(serialized, /500/);
  assert.ok(!serialized.includes("victim@example.com"), "provider response body must not reach the log");
});
