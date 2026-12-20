import assert from "node:assert/strict";
import test from "node:test";

import { requestFingerprint } from "../src/idempotency.ts";
import { corsHeaders } from "../src/cors.ts";

test("requestFingerprint: identical payloads match regardless of key order", () => {
  const a = requestFingerprint({ memo_text: "hello", channel_ids: ["1", "2"], meta: { b: 2, a: 1 } });
  const b = requestFingerprint({ meta: { a: 1, b: 2 }, channel_ids: ["1", "2"], memo_text: "hello" });
  assert.equal(a, b);
});

test("requestFingerprint: different payloads differ (incl. array order)", () => {
  const base = requestFingerprint({ memo_text: "hello" });
  assert.notEqual(requestFingerprint({ memo_text: "hello!" }), base);
  assert.notEqual(
    requestFingerprint({ channel_ids: ["1", "2"] }),
    requestFingerprint({ channel_ids: ["2", "1"] }),
  );
});

test("CORS: Idempotency-Key is allowed and Idempotent-Replayed is exposed to browser clients", () => {
  const env = { FRONTEND_URLS: "https://app.example" };
  const headers = corsHeaders(
    new Request("https://api.example/api/v1/memos", {
      method: "OPTIONS",
      headers: { origin: "https://app.example" },
    }),
    env,
  );
  assert.ok(headers);
  assert.match(String(headers["access-control-allow-headers"]).toLowerCase(), /idempotency-key/);
  assert.match(String(headers["access-control-expose-headers"]).toLowerCase(), /idempotent-replayed/);
});

test("CORS: headers stay unchanged for non-allowed origins", () => {
  const headers = corsHeaders(
    new Request("https://api.example/api/v1/memos", {
      method: "OPTIONS",
      headers: { origin: "https://evil.example" },
    }),
    { FRONTEND_URLS: "https://app.example" },
  );
  assert.equal(headers, undefined);
});
