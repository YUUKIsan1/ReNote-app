import assert from "node:assert/strict";
import test from "node:test";
import {
  base64UrlDecode,
  base64UrlEncode,
  deliverWebPush,
  validatePushEndpoint,
  webPushConfigured,
  WebPushDeliveryError,
  WebPushEndpointRejectedError,
  WebPushNotConfiguredError,
  WebPushSubscriptionGoneError,
} from "../src/web-push.ts";

async function vapidEnv() {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const x = base64UrlDecode(jwk.x);
  const y = base64UrlDecode(jwk.y);
  const publicKey = new Uint8Array(65);
  publicKey[0] = 0x04;
  publicKey.set(x, 1);
  publicKey.set(y, 33);
  return {
    WEB_PUSH_VAPID_PUBLIC_KEY: base64UrlEncode(publicKey),
    WEB_PUSH_VAPID_PRIVATE_KEY: jwk.d,
    WEB_PUSH_VAPID_SUBJECT: "mailto:ops@example.com",
  };
}

async function subscriptionTarget() {
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const publicKey = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  return {
    endpoint: "https://fcm.googleapis.com/fcm/send/abc",
    p256dh: base64UrlEncode(publicKey),
    auth: base64UrlEncode(auth),
  };
}

function requestWith(status) {
  const calls = [];
  return {
    calls,
    async fetch(input, init) {
      calls.push({ input, init });
      return new Response(null, { status });
    },
  };
}

test("webPushConfigured requires both VAPID keys", () => {
  assert.equal(webPushConfigured({}), false);
  assert.equal(webPushConfigured({ WEB_PUSH_VAPID_PUBLIC_KEY: "a" }), false);
  assert.equal(webPushConfigured({ WEB_PUSH_VAPID_PUBLIC_KEY: "a", WEB_PUSH_VAPID_PRIVATE_KEY: "b" }), true);
});

test("deliverWebPush signs a VAPID ES256 request with an aes128gcm body", async () => {
  const env = await vapidEnv();
  const target = await subscriptionTarget();
  const stub = requestWith(201);

  await deliverWebPush(env, target, { title: "t", body: "b", url: "/settings" }, stub.fetch, new Date("2026-09-25T10:00:00Z"));

  const { input, init } = stub.calls[0];
  assert.equal(input, target.endpoint);
  assert.equal(init.method, "POST");
  const authorization = init.headers.authorization;
  assert.match(authorization, /^vapid t=[^,]+, k=[A-Za-z0-9_-]+$/);
  const [jwt, key] = authorization.replace(/^vapid t=/, "").split(", k=");
  assert.equal(key, env.WEB_PUSH_VAPID_PUBLIC_KEY);
  const [headerB64, claimsB64] = jwt.split(".");
  assert.deepEqual(JSON.parse(new TextDecoder().decode(base64UrlDecode(headerB64))), { typ: "JWT", alg: "ES256" });
  const claims = JSON.parse(new TextDecoder().decode(base64UrlDecode(claimsB64)));
  assert.equal(claims.aud, "https://fcm.googleapis.com");
  assert.equal(claims.sub, "mailto:ops@example.com");
  assert.equal(claims.exp, Math.floor(Date.parse("2026-09-25T10:00:00Z") / 1000) + 43200);

  assert.equal(init.headers["content-encoding"], "aes128gcm");
  assert.equal(init.headers.ttl, "2419200");
  // Redirects are refused outright and the request has a hard timeout, so a
  // provider response can never pull the worker into an unchecked hop or hang.
  assert.equal(init.redirect, "error");
  assert.ok(init.signal instanceof AbortSignal);
  // RFC 8188 aes128gcm: salt(16) + rs(4) + idlen(1) + ECDH public key + record.
  const body = new Uint8Array(init.body);
  const view = new DataView(body.buffer, body.byteOffset, body.byteLength);
  assert.equal(view.getUint32(16), 4096);
  assert.equal(body[20], 65);
  assert.ok(body.length > 16 + 4 + 1 + 65 + 16);
});

test("deliverWebPush maps 404/410 to gone and other failures to delivery errors", async () => {
  const env = await vapidEnv();
  const target = await subscriptionTarget();
  await assert.rejects(deliverWebPush(env, target, {}, requestWith(410).fetch), WebPushSubscriptionGoneError);
  await assert.rejects(deliverWebPush(env, target, {}, requestWith(404).fetch), WebPushSubscriptionGoneError);
  await assert.rejects(deliverWebPush(env, target, {}, requestWith(500).fetch), WebPushDeliveryError);
  await assert.rejects(deliverWebPush(env, target, {}, requestWith(403).fetch), WebPushDeliveryError);
  await assert.doesNotReject(deliverWebPush(env, target, {}, requestWith(202).fetch));
});

test("deliverWebPush rejects endpoints outside the push provider allowlist before fetching", async () => {
  const env = await vapidEnv();
  const target = await subscriptionTarget();
  const stub = requestWith(201);

  for (const endpoint of [
    "http://fcm.googleapis.com/fcm/send/x",
    "https://attacker.example.com/collect",
    "https://fcm.googleapis.com.evil.example.com/x",
    "https://user:pass@fcm.googleapis.com/fcm/send/x",
    "https://fcm.googleapis.com:8443/fcm/send/x",
    "https://127.0.0.1/internal",
    "https://169.254.169.254/latest/meta-data",
    "https://[::1]/internal",
    "https://localhost:3000/admin",
  ]) {
    await assert.rejects(
      deliverWebPush(env, { ...target, endpoint }, {}, stub.fetch),
      WebPushEndpointRejectedError,
      `expected rejection for ${endpoint}`,
    );
  }
  assert.equal(stub.calls.length, 0);
});

test("validatePushEndpoint accepts every supported provider boundary", () => {
  for (const endpoint of [
    "https://fcm.googleapis.com/fcm/send/x",
    "https://updates.push.services.mozilla.com/wpush/v2/x",
    "https://wns2-par02p.notify.windows.com/w/?token=x",
    "https://web.push.apple.com/Qabc",
  ]) {
    assert.equal(validatePushEndpoint(` ${endpoint} `), endpoint);
  }
  assert.equal(
    validatePushEndpoint("https://FCM.GOOGLEAPIS.COM/fcm/send/x"),
    "https://fcm.googleapis.com/fcm/send/x",
  );
});

test("deliverWebPush converts aborts and network failures into delivery errors", async () => {
  const env = await vapidEnv();
  const target = await subscriptionTarget();
  await assert.rejects(
    deliverWebPush(env, target, {}, async () => { throw Object.assign(new Error("timeout"), { name: "TimeoutError" }); }),
    WebPushDeliveryError,
  );
  await assert.rejects(
    deliverWebPush(env, target, {}, async () => { throw new TypeError("redirects are not allowed"); }),
    WebPushDeliveryError,
  );
});

test("deliverWebPush refuses when VAPID keys are missing", async () => {
  const target = await subscriptionTarget();
  await assert.rejects(deliverWebPush({}, target, {}, requestWith(201).fetch), WebPushNotConfiguredError);
  await assert.rejects(
    deliverWebPush({ WEB_PUSH_VAPID_PUBLIC_KEY: "bad", WEB_PUSH_VAPID_PRIVATE_KEY: "bad" }, target, {}, requestWith(201).fetch),
    WebPushNotConfiguredError,
  );
});
