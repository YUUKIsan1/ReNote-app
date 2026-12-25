import assert from "node:assert/strict";
import test from "node:test";
import { SignJWT } from "jose";
import { createWorker } from "../src/index.ts";

const issuer = "https://example.supabase.co/auth/v1";
const secret = "a-test-secret-with-enough-entropy";
const subject = "2f1cc6e1-8f0b-4db9-929f-511e157fe821";
const anonId = "3f1cc6e1-8f0b-4db9-929f-511e157fe822";

const baseEnv = {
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

// Records every key and turns into `{success: false}` once `budget` calls ran out.
function stubBinding(budget = Infinity) {
  return {
    calls: [],
    async limit({ key }) {
      this.calls.push(key);
      return { success: this.calls.length <= budget };
    },
  };
}

const readerFactory = () => ({
  async searchPeople() { return []; },
});

const eventsBody = JSON.stringify({
  events: [{ event: "task_completed", surface: "web", properties: { task_id: "1" } }],
  anonymous_id: anonId,
});

test("authenticated API returns 429 with a stable code and Retry-After once over budget", async () => {
  const binding = stubBinding(1);
  const worker = createWorker(readerFactory);
  const env = { ...baseEnv, RATE_LIMIT_API: binding };
  const headers = { authorization: `Bearer ${await token()}` };

  const url = "https://worker.example/api/v1/people/search";
  assert.equal((await worker.fetch(new Request(url, { headers }), env)).status, 200);

  const limited = await worker.fetch(new Request(url, { headers }), env);
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("retry-after"), "60");
  assert.equal((await limited.json()).error.code, "rate_limited");
  assert.deepEqual(binding.calls, [`api:read:${subject}`, `api:read:${subject}`]);
});

test("429 exposes Retry-After to allowed cross-origin browser clients", async () => {
  const worker = createWorker(readerFactory);
  const env = { ...baseEnv, RATE_LIMIT_API: stubBinding(0) };
  const headers = { authorization: `Bearer ${await token()}`, origin: "https://app.example.com" };

  const limited = await worker.fetch(new Request("https://worker.example/api/v1/people/search", { headers }), env);
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("retry-after"), "60");
  assert.equal(limited.headers.get("access-control-expose-headers"), "X-ReNote-Runtime, Retry-After, Idempotent-Replayed");
});

test("read and write classes use separate keys on the API binding", async () => {
  const binding = stubBinding();
  const worker = createWorker(readerFactory);
  const env = { ...baseEnv, RATE_LIMIT_API: binding };
  const headers = { authorization: `Bearer ${await token()}` };

  await worker.fetch(new Request("https://worker.example/api/v1/people/search", { headers }), env);
  await worker.fetch(new Request("https://worker.example/api/v1/account", { method: "DELETE", headers }), env);
  assert.deepEqual(binding.calls, [`api:read:${subject}`, `api:write:${subject}`]);
});

test("requests without an Authorization header never reach the subject limiter", async () => {
  const binding = stubBinding();
  const worker = createWorker(readerFactory);
  const env = { ...baseEnv, RATE_LIMIT_API: binding };

  const response = await worker.fetch(new Request("https://worker.example/api/v1/people/search"), env);
  assert.equal(response.status, 401);
  assert.deepEqual(binding.calls, []);
});

test("unverifiable tokens are left to the route and not counted", async () => {
  const binding = stubBinding();
  const worker = createWorker(readerFactory);
  const env = { ...baseEnv, RATE_LIMIT_API: binding };

  const response = await worker.fetch(new Request("https://worker.example/api/v1/people/search", {
    headers: { authorization: "Bearer not-a-token" },
  }), env);
  assert.equal(response.status, 401);
  assert.deepEqual(binding.calls, []);
});

test("events limits anonymous senders by anonymous_id and authenticated ones by subject", async () => {
  const eventsBinding = stubBinding(1);
  const worker = createWorker();
  const env = { ...baseEnv, RATE_LIMIT_EVENTS: eventsBinding };

  const anonRequest = () => new Request("https://worker.example/api/v1/events", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: eventsBody,
  });
  // First call reaches the writer (503 without Hyperdrive); second is rejected before it.
  assert.equal((await worker.fetch(anonRequest(), env)).status, 503);
  const limited = await worker.fetch(anonRequest(), env);
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("retry-after"), "60");
  assert.deepEqual(eventsBinding.calls, [`events:anon:${anonId}`, `events:anon:${anonId}`]);
});

test("events uses the subject key for authenticated senders", async () => {
  const eventsBinding = stubBinding();
  const worker = createWorker();
  const env = { ...baseEnv, RATE_LIMIT_EVENTS: eventsBinding };

  await worker.fetch(new Request("https://worker.example/api/v1/events", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${await token()}` },
    body: eventsBody,
  }), env);
  assert.deepEqual(eventsBinding.calls, [`events:sub:${subject}`]);
});

test("the coarse IP limiter keys on cf-connecting-ip", async () => {
  const ipBinding = stubBinding(0);
  const worker = createWorker(readerFactory);
  const env = { ...baseEnv, RATE_LIMIT_IP: ipBinding };

  const response = await worker.fetch(new Request("https://worker.example/api/v1/people/search", {
    headers: { "cf-connecting-ip": "203.0.113.10" },
  }), env);
  assert.equal(response.status, 429);
  assert.deepEqual(ipBinding.calls, ["ip:203.0.113.10"]);
});

test("missing bindings fail open and public routes stay reachable", async () => {
  const worker = createWorker(readerFactory);
  const env = { ...baseEnv };

  assert.equal((await worker.fetch(new Request("https://worker.example/api/v1/health"), env)).status, 200);
  const response = await worker.fetch(new Request("https://worker.example/api/v1/people/search", {
    headers: { authorization: `Bearer ${await token()}` },
  }), env);
  assert.equal(response.status, 200);
});

test("health and CORS preflight are not gated", async () => {
  const ipBinding = stubBinding(0);
  const worker = createWorker(readerFactory);
  const env = { ...baseEnv, RATE_LIMIT_IP: ipBinding };

  assert.equal((await worker.fetch(new Request("https://worker.example/api/v1/health", {
    headers: { "cf-connecting-ip": "203.0.113.10" },
  }), env)).status, 200);
  const preflight = await worker.fetch(new Request("https://worker.example/api/v1/people/search", {
    method: "OPTIONS",
    headers: { origin: "https://app.example.com", "cf-connecting-ip": "203.0.113.10" },
  }), env);
  assert.notEqual(preflight.status, 429);
  assert.deepEqual(ipBinding.calls, []);
});

test("public event reads are anonymous, private routes require authentication and both are limited", async () => {
  const app = createWorker(() => ({ async eventRegistration({kind}) { return {kind}; } }));
  const path = "https://api.example.com/api/v1/events/ExampleEventToken1234567";
  const settings = "https://api.example.com/api/v1/calendar/events/42/registration";
  const ip = stubBinding(1);
  const headers = { "cf-connecting-ip": "192.0.2.10" };
  const env = {...baseEnv,RATE_LIMIT_IP:ip};
  const page = await app.fetch(new Request(path,{headers}),env);
  assert.deepEqual(await page.json(), {kind:"public"});
  assert.match(page.headers.get("cache-control"),/no-store/);
  assert.equal((await app.fetch(new Request(path,{headers}),env)).status,429);
  for (const [url,method,kind] of [
    [path+"/registrations","GET","mine"],[path+"/registrations","POST","register"],
    [path+"/registrations","DELETE","cancel"],[settings,"GET","settings"],[settings,"PATCH","settings"],
  ]) {
    const request = new Request(url,{method,body:method==="PATCH" ? "{}" : undefined});
    assert.equal((await app.fetch(request.clone(),baseEnv)).status,401);
    request.headers.set("Authorization","Bearer "+await token());
    const limited = await app.fetch(request.clone(),{...baseEnv,RATE_LIMIT_API:stubBinding(0)});
    assert.equal(limited.status,429);
    assert.deepEqual(await (await app.fetch(request,baseEnv)).json(),{kind});
  }
});
