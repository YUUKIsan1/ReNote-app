import assert from "node:assert/strict";
import test from "node:test";
import { SignJWT } from "jose";
import worker, { createWorker } from "../src/index.ts";
import { authenticate, AuthenticationError, AuthenticationServiceUnavailableError } from "../src/auth.ts";
import { authenticateBot } from "../src/bot-auth.ts";

const subject = "2f1cc6e1-8f0b-4db9-929f-511e157fe821";
const connectionId = "4f1cc6e1-8f0b-4db9-929f-511e157fe821";
const env = { SUPABASE_URL: "https://example.supabase.co", SUPABASE_JWT_SECRET: "a-test-secret-with-enough-entropy",
  MCP_PUBLIC_ORIGIN: "https://worker.example", BOT_OAUTH_ISSUER: "https://auth.example" };
const identity = () => ({ subject, connectionId, clientId: "fixture-client", providerGrantId: "fixture-grant",
  issuer: env.BOT_OAUTH_ISSUER, resource: env.MCP_PUBLIC_ORIGIN + "/mcp", scopes: ["tasks:read"],
  consentVersion: 1, expiresAt: Math.floor(Date.now() / 1000) + 300 });
const request = value => new Request("https://worker.example/mcp", { method: "POST", headers: { authorization: `Bearer ${value}` } });
async function jwt(claims = {}) {
  return new SignJWT({ role: "authenticated", ...claims }).setProtectedHeader({ alg: "HS256" }).setSubject(subject)
    .setIssuer(env.SUPABASE_URL + "/auth/v1").setAudience("authenticated").setIssuedAt().setExpirationTime("5m")
    .sign(new TextEncoder().encode(env.SUPABASE_JWT_SECRET));
}

test("normal REST rejects every client_id-bearing Supabase token before DB dispatch", async () => {
  let reads = 0;
  const app = createWorker(() => { reads += 1; throw new Error("must not provision"); });
  for (const client_id of ["fixture-client", "", null, {}, []]) {
    const token = await jwt({ client_id });
    const response = await app.fetch(new Request("https://worker.example/api/v1/projects", { headers: { authorization: `Bearer ${token}` } }), env);
    assert.equal(response.status, 401);
  }
  assert.equal(reads, 0);
  const session = await authenticate(request(await jwt()), env);
  assert.equal(session.kind, "browser");
});

test("browser JWT and Bot credential cannot cross the two ingress boundaries", async () => {
  let validations = 0;
  const runtime = { ...env, BOT_AUTH: { async verifyAccessToken() { validations += 1; return identity(); } } };
  await assert.rejects(authenticateBot(request(await jwt()), runtime), AuthenticationError);
  assert.equal(validations, 0);
  assert.equal((await worker.fetch(request(await jwt()), runtime)).status, 401);
  const rest = await worker.fetch(new Request("https://worker.example/api/v1/projects", { headers: { authorization: "Bearer opaque-fixture" } }), runtime);
  assert.equal(rest.status, 401);
  assert.equal(validations, 0);
});

test("Bot credential comes only from the internal verifier and binds all identity claims", async () => {
  const calls = [];
  const value = await authenticateBot(request("opaque-fixture"), { ...env, BOT_AUTH: {
    async verifyAccessToken(...args) { calls.push(args); return identity(); },
  } });
  assert.equal(value.subject, subject);
  assert.deepEqual(calls, [["opaque-fixture", env.MCP_PUBLIC_ORIGIN + "/mcp"]]);
  for (const bad of [null, { ...identity(), issuer: "https://other.example" }, { ...identity(), resource: "https://other.example/mcp" },
    { ...identity(), expiresAt: 1 }, { ...identity(), scopes: ["admin"] }, { ...identity(), connectionId: "1" },
    { ...identity(), consentVersion: 0 }, { ...identity(), clientId: "" }]) {
    await assert.rejects(authenticateBot(request("opaque-fixture"), { ...env, BOT_AUTH: { async verifyAccessToken() { return bad; } } }), AuthenticationError);
  }
});

test("missing or failed verifier stays closed without Supabase/provision fallback", async () => {
  await assert.rejects(authenticateBot(request("opaque-fixture"), env), AuthenticationServiceUnavailableError);
  await assert.rejects(authenticateBot(request("opaque-fixture"), { ...env, BOT_AUTH: { async verifyAccessToken() { throw new Error("upstream private body"); } } }), AuthenticationServiceUnavailableError);
  const denied = await worker.fetch(request("opaque-fixture"), env);
  assert.equal(denied.status, 503);
  assert.doesNotMatch(await denied.text(), /opaque-fixture|private body/);
});

test("Bot credential expires at the exact verifier timestamp boundary", async t => {
  const now = Math.floor(Date.now() / 1000);
  t.mock.method(Date, "now", () => now * 1000);
  for (const expiresAt of [now - 1, now]) {
    await assert.rejects(authenticateBot(request("opaque-fixture"), { ...env,
      BOT_AUTH: { async verifyAccessToken() { return { ...identity(), expiresAt }; } },
    }), AuthenticationError);
  }
  assert.equal((await authenticateBot(request("opaque-fixture"), { ...env,
    BOT_AUTH: { async verifyAccessToken() { return { ...identity(), expiresAt: now + 1 }; } },
  })).expiresAt, now + 1);
});
