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

async function token() {
  return new SignJWT({ role: "authenticated" })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(subject)
    .setIssuer(issuer)
    .setAudience("authenticated")
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(new TextEncoder().encode(secret));
}

function stubBinding(budget = Infinity) {
  return {
    calls: [],
    async limit({ key }) {
      this.calls.push(key);
      return { success: this.calls.length <= budget };
    },
  };
}

const eventsBody = JSON.stringify({
  events: [{ event: "task_completed", surface: "web", properties: { task_id: "1" } }],
  anonymous_id: anonId,
});

// A stream body carries no Content-Length, and the pull counter shows how
// much of it was consumed before the worker rejected the request.
function countedStream(byteLength, pulls) {
  const encoder = new TextEncoder();
  let sent = 0;
  return new ReadableStream({
    pull(controller) {
      pulls.count += 1;
      const chunk = Math.min(16_384, byteLength - sent);
      if (chunk <= 0) return controller.close();
      sent += chunk;
      controller.enqueue(encoder.encode("x".repeat(chunk)));
    },
  });
}

function streamRequest(url, byteLength, headers = {}) {
  const pulls = { count: 0 };
  const request = new Request(url, {
    method: "POST",
    headers,
    body: countedStream(byteLength, pulls),
    duplex: "half",
  });
  return { request, pulls };
}

test("events rejects an over-limit declared Content-Length without reading the body", async () => {
  const worker = createWorker();
  const { request, pulls } = streamRequest("https://worker.example/api/v1/events", 33_554_553, {
    "content-type": "application/json",
    "content-length": "33554553",
  });

  const response = await worker.fetch(request, { ...baseEnv, RATE_LIMIT_EVENTS: stubBinding() });
  assert.equal(response.status, 413);
  assert.equal((await response.json()).error.code, "payload_too_large");
  // At most the single chunk pulled during Request construction; the worker
  // itself never touches the stream when the declared length is already over.
  assert.ok(pulls.count <= 1, `expected no body consumption, consumed ${pulls.count} chunks`);
});

test("events rejects an undeclared stream once the byte count passes the cap", async () => {
  const worker = createWorker();
  const { request, pulls } = streamRequest("https://worker.example/api/v1/events", 262_265, {
    "content-type": "application/json",
  });
  assert.equal(request.headers.get("content-length"), null);

  const response = await worker.fetch(request, { ...baseEnv, RATE_LIMIT_EVENTS: stubBinding() });
  assert.equal(response.status, 413);
  assert.equal((await response.json()).error.code, "payload_too_large");
  // Stops at 64 KiB + one chunk instead of consuming all 262,265 bytes.
  assert.ok(pulls.count <= 6, `expected early abort, consumed ${pulls.count} chunks`);
});

test("events byte cap wins over an already-exhausted events quota", async () => {
  const worker = createWorker();
  const binding = stubBinding(0);
  const { request } = streamRequest("https://worker.example/api/v1/events", 200_000, {
    "content-type": "application/json",
    "content-length": "200000",
  });

  const response = await worker.fetch(request, { ...baseEnv, RATE_LIMIT_EVENTS: binding });
  assert.equal(response.status, 413);
  assert.deepEqual(binding.calls, []);
});

test("other JSON write endpoints reject oversized bodies with 413", async () => {
  const worker = createWorker();
  const patch = new Request("https://worker.example/api/v1/me", {
    method: "PATCH",
    headers: {
      "content-type": "application/json",
      "content-length": "1200000",
      authorization: `Bearer ${await token()}`,
    },
    body: countedStream(1_200_000, { count: 0 }),
    duplex: "half",
  });

  const response = await worker.fetch(patch, { ...baseEnv });
  assert.equal(response.status, 413);
  assert.equal((await response.json()).error.code, "payload_too_large");
});

test("a stream read failure is a 400, not a 500", async () => {
  const worker = createWorker();
  const request = new Request("https://worker.example/api/v1/events", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: new ReadableStream({
      pull(controller) {
        controller.error(new Error("client aborted"));
      },
    }),
    duplex: "half",
  });

  const response = await worker.fetch(request, { ...baseEnv, RATE_LIMIT_EVENTS: stubBinding() });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error.code, "bad_request");
});

test("normal-sized JSON bodies still reach the route", async () => {
  const worker = createWorker();
  const binding = stubBinding();
  const response = await worker.fetch(new Request("https://worker.example/api/v1/events", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: eventsBody,
  }), { ...baseEnv, RATE_LIMIT_EVENTS: binding });
  // Passes the byte cap and the quota check, then fails only at the writer.
  assert.equal(response.status, 503);
  assert.deepEqual(binding.calls, [`events:anon:${anonId}`]);
});
