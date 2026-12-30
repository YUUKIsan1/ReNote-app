import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { Pool } from "pg";

// Exercise the production scheduled entrypoint and private Durable Object with local storage.
registerHooks({ resolve(specifier, context, next) {
  if (specifier === "cloudflare:workers") return { url: "data:text/javascript,export class WorkerEntrypoint {}", shortCircuit: true };
  return next(specifier, context);
} });
globalThis.Cloudflare = { compatibilityFlags: { global_fetch_strictly_public: true } };
const { default: worker, BotOAuthState } = await import("../src/entrypoint.ts");
const time = Date.parse("2026-12-31T18:05:00Z");
const day = 86400000;

function fixture(t, count = 2) {
  const origin = "https://overnight.example";
  const env = {
    BOT_REQUEST_CONVERSATIONS_ENABLED: "true", BOT_REQUEST_OVERNIGHT_ENABLED: "true",
    BOT_REQUESTS_OVERNIGHT_SUBJECT: crypto.randomUUID(), BOT_REQUESTS_OVERNIGHT_CONNECTION_ID: crypto.randomUUID(),
    BOT_REQUESTS_OVERNIGHT_WEBHOOK_URL: origin + "/notify", BOT_REQUESTS_OVERNIGHT_WEBHOOK_ORIGIN: origin,
    BOT_REQUESTS_OVERNIGHT_WEBHOOK_PATH: "/notify", BOT_REQUESTS_OVERNIGHT_WEBHOOK_KEY: crypto.randomUUID(),
    HYPERDRIVE_WRITER: { connectionString: "postgres://fixture" },
  };
  const data = new Map(), posts = [], logs = [], reads = [];
  let tail = Promise.resolve();
  const state = {
    storage: { async get(key) { return data.get(key); }, async put(key, value) { data.set(key, value); } },
    blockConcurrencyWhile(fn) { tail = tail.then(fn); return tail; },
  };
  env.BOT_OAUTH_STATE = {
    idFromName: name => name,
    get: () => new BotOAuthState(state, env),
  };
  t.mock.method(console, "error", (...args) => logs.push(args));
  t.mock.method(Pool.prototype, "connect", async () => ({
    release() {},
    async query(sql, params) {
      if (sql.includes("FROM users")) return { rows: [{ id: "7" }] };
      if (sql.includes("FROM bot_requests")) {
        reads.push(params);
        const texts = Array.isArray(count) ? count : Array(count).fill("確認");
        return { rows: texts.map(instruction => ({instruction})) };
      }
      return { rows: [] };
    },
  }));
  const network = { address: "8.8.8.8", status: 200 };
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (String(url).startsWith("https://cloudflare-dns.com/")) {
      return Response.json({ Status: 0, Answer: [{ type: 1, data: network.address }] });
    }
    posts.push({ url, init });
    if (!network.status) throw Error(String(url) + init.headers.authorization);
    return new Response(null, { status: network.status });
  });
  async function run(scheduledTime = time, patch = {}, cron = "5 18 * * *") {
    const jobs = [];
    worker.scheduled({ cron, scheduledTime }, { ...env, ...patch }, { waitUntil: job => jobs.push(job) });
    await Promise.all(jobs);
    return jobs.length;
  }
  return { env, run, posts, logs, network, reads, data };
}

test("only the daily trigger dispatches one count, across concurrent calls, restarts and late retries", async t => {
  const { run, posts, env, data, reads } = fixture(t);
  assert.equal(await run(), 1);
  assert.deepEqual(reads, [["7", env.BOT_REQUESTS_OVERNIGHT_SUBJECT, env.BOT_REQUESTS_OVERNIGHT_CONNECTION_ID]]);
  await run(time + 1000);
  assert.equal(posts.length, 1);
  const { url, init } = posts[0];
  assert.equal(url, env.BOT_REQUESTS_OVERNIGHT_WEBHOOK_URL);
  assert.ok(init.headers.authorization === "Bearer " + env.BOT_REQUESTS_OVERNIGHT_WEBHOOK_KEY);
  assert.equal(init.redirect, "manual");
  assert.equal(init.method, "POST");
  assert.deepEqual(JSON.parse(init.body), { event: "bot_request.overnight_ready", count: 2 });
  await Promise.all([run(time + day), run(time + day)]);
  await run(time);
  assert.equal(posts.length, 2);
  assert.equal(data.size, 1);
});

test("the five-minute tick at the same time runs the original jobs only", async t => {
  const { run, posts, reads } = fixture(t);
  assert.ok(await run(time, {}, "*/5 * * * *") > 1);
  assert.deepEqual([reads.length, posts.length], [0, 0]);
});

test("empty overnight queue does not send", async t => {
  const { run, posts, reads } = fixture(t, 0);
  await run();
  assert.deepEqual([reads.length, posts.length], [1, 0]);
});

test("both switches and all six independent settings are required before DB access", async t => {
  const { env, run, posts, reads, data } = fixture(t);
  for (const name of Object.keys(env).filter(k => k.startsWith("BOT_REQUEST"))) {
    for (const value of [undefined, " ", "invalid value"]) await run(time, { [name]: value });
  }
  await run(time, { BOT_REQUEST_OVERNIGHT_ENABLED: "false" });
  await run(time, { BOT_OAUTH_STATE: undefined });
  await run(time, { BOT_REQUESTS_OVERNIGHT_WEBHOOK_PATH: "/other" });
  await run(time, { BOT_REQUESTS_OVERNIGHT_WEBHOOK_URL: "http://overnight.example/notify" });
  assert.deepEqual([reads.length, posts.length, data.size], [0, 0, 0]);
});

test("reservation failure never falls back to a direct send or logs exception details", async t => {
  const { run, posts, logs, env } = fixture(t);
  env.BOT_OAUTH_STATE.get = () => ({ async fetch() { throw Error(env.BOT_REQUESTS_OVERNIGHT_WEBHOOK_KEY); } });
  await run();
  assert.deepEqual(posts, []);
  assert.deepEqual(logs, [["[bot-overnight-wake] job failed"]]);
});

test("DNS refusal, redirect and transport failure stay closed with no same-night retry or secret logs", async t => {
  const { run, posts, network, logs, env } = fixture(t);
  network.address = "10.0.0.1";
  await run();
  assert.equal(posts.length, 0);
  network.address = "8.8.8.8";
  network.status = 302;
  await run(time + day);
  await run(time + day);
  network.status = 0;
  await run(time + 2 * day);
  await run(time + 2 * day);
  assert.equal(posts.length, 2);
  assert.ok(logs.length >= 3);
  for (const [key, value] of Object.entries(env)) {
    if (key.startsWith("BOT_REQUESTS_OVERNIGHT_")) assert.ok(!JSON.stringify(logs).includes(value));
  }
});

test("only actionable instructions count towards the overnight notification", async t => {
  const {run, posts} = fixture(t, ["通常", "確認\n参考資料：[以前の題名](/documents/1)だけ使用"]);
  await run();
  assert.deepEqual(JSON.parse(posts[0].init.body), {event:"bot_request.overnight_ready",count:1});
});
