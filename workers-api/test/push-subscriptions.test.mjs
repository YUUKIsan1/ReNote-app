import assert from "node:assert/strict";
import test from "node:test";
import { generateKeyPair, SignJWT } from "jose";
import { createWorker } from "../src/index.ts";
import {
  deletePushSubscription,
  PushSubscriptionNotFoundError,
  PushSubscriptionValidationError,
  queryPushSubscriptions,
  sendTestPushDeliveries,
  upsertPushSubscription,
} from "../src/push-subscriptions.ts";
import { base64UrlDecode, base64UrlEncode } from "../src/web-push.ts";

const VALID_ENDPOINT = "https://fcm.googleapis.com/fcm/send/abc123";
const VALID_KEYS = {
  p256dh: base64UrlEncode(new Uint8Array([0x04, ...new Uint8Array(64).fill(1)])),
  auth: base64UrlEncode(new Uint8Array(16).fill(2)),
};

async function vapidEnv() {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const publicKey = new Uint8Array(65);
  publicKey[0] = 0x04;
  publicKey.set(base64UrlDecode(jwk.x), 1);
  publicKey.set(base64UrlDecode(jwk.y), 33);
  return {
    WEB_PUSH_VAPID_PUBLIC_KEY: base64UrlEncode(publicKey),
    WEB_PUSH_VAPID_PRIVATE_KEY: jwk.d,
  };
}

const issuer = "https://example.supabase.co/auth/v1";
const secret = "a-test-secret-with-enough-entropy";
const subject = "2f1cc6e1-8f0b-4db9-929f-511e157fe821";
const env = {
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

function clientWith(rows) {
  const calls = [];
  return {
    calls,
    async query(text, values) {
      calls.push({ text, values });
      // Transaction control and advisory locks consume no fixture rows.
      if (/^\s*(BEGIN|COMMIT|ROLLBACK)/i.test(text) || /pg_advisory/i.test(text)) return { rows: [] };
      return { rows: rows.shift() ?? [] };
    },
  };
}

test("push subscription list returns only the user's endpoints", async () => {
  const created = new Date("2026-09-01T00:00:00.000Z");
  const client = clientWith([[{ id: 3, endpoint: "https://push.example/x", created_at: created }]]);
  const payload = await queryPushSubscriptions(client, "7");
  assert.deepEqual(payload, { subscriptions: [{ id: 3, endpoint: "https://push.example/x", created_at: "2026-09-01T00:00:00Z" }] });
  assert.deepEqual(client.calls[0].values, ["7"]);
  assert.match(client.calls[0].text, /WHERE user_id = \$1::bigint/);
});

test("push subscription upsert scopes to the user and dedupes on endpoint", async () => {
  const client = clientWith([[{ count: 0 }], [{ id: 9, endpoint: VALID_ENDPOINT, created_at: new Date("2026-09-01T00:00:00.000Z") }]]);
  const payload = await upsertPushSubscription(client, "7", { endpoint: ` ${VALID_ENDPOINT} `, keys: VALID_KEYS });
  assert.equal(payload.subscription.id, 9);
  const count = client.calls.find((call) => /SELECT COUNT/.test(call.text));
  const insert = client.calls.find((call) => /INSERT INTO push_subscriptions/.test(call.text));
  assert.deepEqual(count.values, ["7", VALID_ENDPOINT]);
  assert.deepEqual(insert.values, ["7", VALID_ENDPOINT, VALID_KEYS.p256dh, VALID_KEYS.auth]);
  assert.match(insert.text, /ON CONFLICT \(endpoint\) DO UPDATE/);
});

test("push subscription input validation mirrors Rails messages", async () => {
  const client = clientWith([]);
  await assert.rejects(upsertPushSubscription(client, "7", null), /subscription/);
  await assert.rejects(upsertPushSubscription(client, "7", { keys: VALID_KEYS }), /endpoint を指定してください/);
  await assert.rejects(upsertPushSubscription(client, "7", { endpoint: VALID_ENDPOINT, keys: { p256dh: "p" } }), /keys\.p256dh と keys\.auth を指定してください/);
  assert.equal(client.calls.length, 0);
});

test("push subscription upsert rejects endpoints outside the push provider allowlist", async () => {
  const rejected = [
    "http://fcm.googleapis.com/fcm/send/x",
    "https://attacker.example.com/collect",
    "https://fcm.googleapis.com.evil.example.com/x",
    "https://user:pass@fcm.googleapis.com/fcm/send/x",
    "https://fcm.googleapis.com:8443/fcm/send/x",
    "https://127.0.0.1/internal",
    "https://[::1]/internal",
    "not-a-url",
  ];
  for (const endpoint of rejected) {
    const client = clientWith([]);
    await assert.rejects(
      upsertPushSubscription(client, "7", { endpoint, keys: VALID_KEYS }),
      PushSubscriptionValidationError,
      `expected rejection for ${endpoint}`,
    );
    assert.equal(client.calls.length, 0);
  }

  const accepted = [
    "https://fcm.googleapis.com/fcm/send/x",
    "https://updates.push.services.mozilla.com/wpush/v2/x",
    "https://wns2-par02p.notify.windows.com/w/?token=x",
    "https://web.push.apple.com/Qabc",
  ];
  for (const endpoint of accepted) {
    const client = clientWith([[{ count: 0 }], [{ id: 1, endpoint, created_at: new Date("2026-09-01T00:00:00.000Z") }]]);
    await upsertPushSubscription(client, "7", { endpoint, keys: VALID_KEYS });
    const insert = client.calls.find((call) => /INSERT INTO push_subscriptions/.test(call.text));
    assert.ok(insert, `expected insert for ${endpoint}`);
    assert.equal(insert.values[1], endpoint);
  }
});

test("push subscription upsert validates the subscription key format", async () => {
  for (const keys of [
    { p256dh: "not base64!!!", auth: VALID_KEYS.auth },
    { p256dh: VALID_KEYS.p256dh, auth: "aGk=".replace("=", "") },
    { p256dh: base64UrlEncode(new Uint8Array(64)), auth: VALID_KEYS.auth },
    { p256dh: VALID_KEYS.p256dh, auth: base64UrlEncode(new Uint8Array(32)) },
  ]) {
    const client = clientWith([]);
    await assert.rejects(
      upsertPushSubscription(client, "7", { endpoint: VALID_ENDPOINT, keys }),
      PushSubscriptionValidationError,
    );
    assert.equal(client.calls.length, 0);
  }
});

test("push subscription upsert caps at ten per user but re-keying an existing endpoint still works", async () => {
  const full = clientWith([[{ count: 10 }]]);
  await assert.rejects(
    upsertPushSubscription(full, "7", { endpoint: VALID_ENDPOINT, keys: VALID_KEYS }),
    /10件まで/,
  );
  assert.equal(full.calls.filter((call) => /INSERT INTO/.test(call.text)).length, 0);
  // The cap rejection still rolls back the lock-holding transaction.
  assert.equal(full.calls.at(-1).text, "ROLLBACK");

  const rekey = clientWith([[{ count: 9 }], [{ id: 9, endpoint: VALID_ENDPOINT, created_at: new Date("2026-09-01T00:00:00.000Z") }]]);
  await upsertPushSubscription(rekey, "7", { endpoint: VALID_ENDPOINT, keys: VALID_KEYS });
});

test("push subscription upsert serializes the count check and insert under a per-user advisory lock", async () => {
  const client = clientWith([[{ count: 0 }], [{ id: 9, endpoint: VALID_ENDPOINT, created_at: new Date("2026-09-01T00:00:00.000Z") }]]);
  await upsertPushSubscription(client, "7", { endpoint: VALID_ENDPOINT, keys: VALID_KEYS });

  const order = client.calls.map((call) => call.text.trim().split("\n")[0]);
  assert.deepEqual(order, [
    "BEGIN",
    "SELECT pg_advisory_xact_lock(hashtext($1::text))",
    "SELECT COUNT(*)::int AS count FROM push_subscriptions WHERE user_id = $1::bigint AND endpoint <> $2",
    "INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, created_at, updated_at)",
    "COMMIT",
  ]);
  assert.deepEqual(client.calls[1].values, ["push_subscriptions:7"]);
});

test("test deliveries delete stored rows whose endpoint fails validation", async () => {
  const calls = [];
  const client = {
    calls,
    async query(text, values) {
      calls.push({ text, values });
      if (/SELECT id, endpoint, p256dh, auth FROM push_subscriptions/.test(text)) {
        return {
          rows: [
            { id: "1", endpoint: "https://legacy.example.com/bad", ...VALID_KEYS },
            { id: "2", endpoint: VALID_ENDPOINT, ...VALID_KEYS },
          ],
        };
      }
      return { rows: [] };
    },
  };
  const fetched = [];
  const result = await sendTestPushDeliveries(client, "7", await vapidEnv(), async (endpoint) => {
    fetched.push(endpoint);
    return new Response(null, { status: 201 });
  });

  assert.deepEqual(result, { delivered: 0, failed: 2 });
  // The valid row fails too because its keys are not a real ECDH pair — but the
  // fetch must never run for the non-provider endpoint, and only that row is
  // deleted as terminally invalid.
  assert.deepEqual(fetched, []);
  const deletes = calls.filter((call) => /DELETE FROM push_subscriptions/.test(call.text));
  assert.deepEqual(deletes.map((call) => call.values), [["1"]]);
});

test("push subscription delete scopes to the owner and 404s otherwise", async () => {
  const client = clientWith([[{ id: 5 }]]);
  await deletePushSubscription(client, "7", "5");
  assert.deepEqual(client.calls[0].values, ["5", "7"]);
  const missing = clientWith([]);
  await assert.rejects(deletePushSubscription(missing, "7", "5"), PushSubscriptionNotFoundError);
});

test("push subscription routes exercise the Workers contract", async () => {
  const calls = [];
  const pushWorker = createWorker(() => ({
    async listPushSubscriptions() { calls.push("list"); return { subscriptions: [{ id: 1, endpoint: "https://push.example/x", created_at: "2026-09-01T00:00:00Z" }] }; },
    async upsertPushSubscription(input) { calls.push(["upsert", input]); return { subscription: { id: 2, endpoint: input.endpoint, created_at: "2026-09-01T00:00:00Z" } }; },
    async deletePushSubscription(id) { calls.push(["delete", id]); },
    async sendTestPushNotifications() { calls.push("test"); return { delivered: 1, failed: 0 }; },
  }));
  const headers = { authorization: `Bearer ${await token()}`, "content-type": "application/json" };

  const list = await pushWorker.fetch(new Request("https://worker.example/api/v1/push_subscriptions", { headers }), env);
  assert.equal(list.status, 200);
  assert.deepEqual(await list.json(), { subscriptions: [{ id: 1, endpoint: "https://push.example/x", created_at: "2026-09-01T00:00:00Z" }], configured: false });

  const created = await pushWorker.fetch(new Request("https://worker.example/api/v1/push_subscriptions", {
    method: "POST", headers,
    body: JSON.stringify({ subscription: { endpoint: "https://push.example/x", keys: { p256dh: "p", auth: "a" } } }),
  }), env);
  assert.equal(created.status, 201);

  const missingParam = await pushWorker.fetch(new Request("https://worker.example/api/v1/push_subscriptions", {
    method: "POST", headers, body: JSON.stringify({}),
  }), env);
  assert.equal(missingParam.status, 400);
  assert.equal((await missingParam.json()).error.message, "param is missing or the value is empty: subscription");

  const removed = await pushWorker.fetch(new Request("https://worker.example/api/v1/push_subscriptions/3", { method: "DELETE", headers }), env);
  assert.equal(removed.status, 204);

  const unconfigured = await pushWorker.fetch(new Request("https://worker.example/api/v1/push_subscriptions/test", { method: "POST", headers }), env);
  assert.equal(unconfigured.status, 503);
  assert.equal((await unconfigured.json()).error.message, "プッシュ通知がサーバー側で未設定です");

  const configuredEnv = { ...env, WEB_PUSH_VAPID_PUBLIC_KEY: "pub", WEB_PUSH_VAPID_PRIVATE_KEY: "priv" };
  const testSend = await pushWorker.fetch(new Request("https://worker.example/api/v1/push_subscriptions/test", { method: "POST", headers }), configuredEnv);
  assert.equal(testSend.status, 200);
  assert.deepEqual(await testSend.json(), { delivered: 1, failed: 0 });

  const notFound = createWorker(() => ({ async deletePushSubscription() { throw new PushSubscriptionNotFoundError("4"); } }));
  const missing = await notFound.fetch(new Request("https://worker.example/api/v1/push_subscriptions/4", { method: "DELETE", headers }), env);
  assert.equal(missing.status, 404);

  const invalid = createWorker(() => ({ async upsertPushSubscription() { throw new PushSubscriptionValidationError("endpoint を指定してください"); } }));
  const bad = await invalid.fetch(new Request("https://worker.example/api/v1/push_subscriptions", {
    method: "POST", headers,
    body: JSON.stringify({ subscription: { endpoint: "", keys: { p256dh: "p", auth: "a" } } }),
  }), env);
  assert.equal(bad.status, 400);
});
