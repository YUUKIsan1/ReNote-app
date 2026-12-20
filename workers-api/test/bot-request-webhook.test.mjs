import assert from "node:assert/strict";
import test from "node:test";
import { BOT_REQUEST_WAKE_BODY, allowedWebhookTarget, pilotWake, postBotRequestWake, publicWebhookAddress, webhookTarget } from "../src/bot-request-webhook.ts";

const subject = "11111111-1111-4111-8111-111111111111";
const connection = "22222222-2222-4222-8222-222222222222";
const env = {
  BOT_REQUESTS_WEBHOOK_ENABLED: "true",
  BOT_REQUESTS_WEBHOOK_URL: "https://routine.example/hook",
  BOT_REQUESTS_WEBHOOK_ORIGIN: "https://routine.example",
  BOT_REQUESTS_WEBHOOK_PATH: "/hook",
  BOT_REQUESTS_WEBHOOK_KEY: "pilot-key",
  BOT_REQUESTS_PILOT_SUBJECT: subject,
  BOT_REQUESTS_PILOT_CONNECTION_ID: connection,
};
const publicLookup = async () => ["8.8.8.8"];

test("webhook targets stay https on 443 and reject local or private hosts", () => {
  assert.equal(webhookTarget("https://routine.example/hook")?.hostname, "routine.example");
  for (const raw of [
    undefined, "", "http://routine.example/hook", "https://routine.example:8443/hook",
    "https://user:pass@routine.example/hook", "https://127.0.0.1/hook", "https://10.1.2.3/hook",
    "https://169.254.169.254/latest", "https://192.168.0.1/hook", "https://localhost/hook",
    "https://metadata.google.internal/hook",     "https://[::1]/hook", "https://8.8.8.8/hook", "https://[::ffff:127.0.0.1]/hook",
    "https://[::ffff:169.254.169.254]/latest", "https://[::ffff:7f00:1]/hook",
    "https://[0:0:0:0:0:ffff:a9fe:a9fe]/hook", "https://[::ffff:8.8.8.8]/hook",
    "https://[2001:db8::1]/hook", "https://routine.example/hook?x=1", "javascript:alert(1)",
  ]) assert.equal(webhookTarget(raw), null, String(raw));
});

test("the destination must match the separate official origin and path", () => {
  assert.equal(allowedWebhookTarget(env)?.href, "https://routine.example/hook");
  assert.equal(pilotWake(env, subject, connection), true);
  for (const patch of [
    { BOT_REQUESTS_WEBHOOK_ORIGIN: undefined, BOT_REQUESTS_WEBHOOK_PATH: undefined },
    { BOT_REQUESTS_WEBHOOK_URL: "https://other.example/hook" },
    { BOT_REQUESTS_WEBHOOK_URL: "https://routine.example/hook/extra" },
    { BOT_REQUESTS_WEBHOOK_URL: "https://routine.example/other" },
    { BOT_REQUESTS_WEBHOOK_URL: "https://routine.example/hook?x=1" },
    { BOT_REQUESTS_WEBHOOK_ORIGIN: "https://other.example" },
    { BOT_REQUESTS_WEBHOOK_PATH: "/other" },
    { BOT_REQUESTS_WEBHOOK_PATH: "/hook/extra" },
    { BOT_REQUESTS_WEBHOOK_ORIGIN: "https://8.8.8.8", BOT_REQUESTS_WEBHOOK_PATH: "/hook", BOT_REQUESTS_WEBHOOK_URL: "https://8.8.8.8/hook" },
    { BOT_REQUESTS_WEBHOOK_ORIGIN: "https://[::ffff:7f00:1]", BOT_REQUESTS_WEBHOOK_PATH: "/hook", BOT_REQUESTS_WEBHOOK_URL: "https://[::ffff:127.0.0.1]/hook" },
  ]) {
    assert.equal(allowedWebhookTarget({ ...env, ...patch }), null);
    assert.equal(pilotWake({ ...env, ...patch }, subject, connection), false);
  }
});

test("an internal resolution or a redirect is not followed", async () => {
  assert.equal(publicWebhookAddress("8.8.8.8"), true);
  assert.equal(publicWebhookAddress("2001:4860:4860::8888"), true);
  for (const address of ["10.1.2.3", "127.0.0.1", "169.254.169.254", "192.168.0.1", "::1", "fc00::1", "fe80::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:8.8.8.8", "0.0.0.0"]) {
    assert.equal(publicWebhookAddress(address), false, address);
  }
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), redirect: init.redirect });
    return new Response(null, { status: 200 });
  };
  for (const lookup of [
    async () => ["10.1.2.3"],
    async () => ["::ffff:127.0.0.1"],
    async () => ["8.8.8.8", "10.0.0.1"],
    async () => [],
    async () => { throw new Error("resolver down"); },
  ]) {
    calls.length = 0;
    assert.equal(await postBotRequestWake(env, fetchImpl, lookup), "rejected");
    assert.equal(calls.length, 0);
  }
  assert.equal(await postBotRequestWake(env, fetchImpl, publicLookup), "accepted");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://routine.example/hook");
  calls.length = 0;
  const redirected = await postBotRequestWake(env, async (url, init) => {
    calls.push({ url: String(url), redirect: init.redirect, location: "https://169.254.169.254/" });
    return new Response(null, { status: 302, headers: { location: "https://169.254.169.254/" } });
  }, publicLookup);
  assert.equal(redirected, "rejected");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].redirect, "manual");
  assert.equal(calls[0].url, "https://routine.example/hook");
});

const specialAddresses = [
  "2002:7f00:1::1", "2002:a9fe:a9fe::", "2002:a00:1::1",
  "64:ff9b:1::1", "64:ff9b:1:1234::1",
  "2001::1", "2001:0:4136:e378:8000:63bf:3fff:fdd2",
  "198.18.0.0", "198.18.255.255", "198.19.0.0", "198.19.255.255",
];

test("resolved transition and benchmark addresses reject embedded private destinations", () => {
  for (const address of specialAddresses) {
    assert.equal(publicWebhookAddress(address), false, address);
  }
  for (const address of ["2002:808:808::1", "2001:4860:4860::8888", "198.17.255.255", "198.20.0.0"]) {
    assert.equal(publicWebhookAddress(address), true, address);
  }
});

test("a special address in any DNS answer prevents the authenticated webhook POST", async () => {
  let sends = 0;
  const fetchImpl = async () => {
    sends += 1;
    return new Response(null, { status: 200 });
  };
  for (const address of specialAddresses) {
    assert.equal(await postBotRequestWake(env, fetchImpl, async () => ["8.8.8.8", address]), "rejected");
  }
  assert.equal(sends, 0);
});

test("only the configured pilot can wake, and 200 does not mean finished", async () => {
  assert.equal(pilotWake(env, subject, connection), true);
  assert.equal(pilotWake({ ...env, BOT_REQUESTS_WEBHOOK_ENABLED: "TRUE" }, subject, connection), false);
  assert.equal(pilotWake(env, subject, "33333333-3333-4333-8333-333333333333"), false);
  const calls = [];
  const logs = [];
  const original = console.error;
  console.error = (...args) => logs.push(args.join(" "));
  try {
    const accepted = await postBotRequestWake(env, async (url, init) => {
      calls.push({ url, body: init.body, redirect: init.redirect });
      return new Response("secret", { status: 200 });
    }, publicLookup);
    assert.equal(accepted, "accepted");
    assert.equal(calls[0].body, BOT_REQUEST_WAKE_BODY);
    assert.equal(calls[0].redirect, "manual");
    const rejected = await postBotRequestWake(env, async () => new Response(null, { status: 302, headers: { location: "https://169.254.169.254/" } }), publicLookup);
    assert.equal(rejected, "rejected");
    const unknown = await postBotRequestWake(env, async () => { throw new Error("pilot-key leaked"); }, publicLookup);
    assert.equal(unknown, "unknown");
  } finally {
    console.error = original;
  }
  assert.equal(logs.some(line => line.includes("pilot-key") || line.includes("routine.example") || line.includes("secret")), false);
});
