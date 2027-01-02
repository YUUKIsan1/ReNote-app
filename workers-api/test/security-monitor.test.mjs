import assert from "node:assert/strict";
import test from "node:test";
import {
  actorForObservation, actorKeyFor, alertsFor, createSecurityMonitor, DEFAULT_THRESHOLDS, idTargetOf, runSecurityAlerts,
  summarizeWindow, thresholdsFrom, WINDOW_MS, windowOf,
} from "../src/security-monitor.ts";

function memoryKv() {
  const store = new Map();
  const puts = [];
  return {
    store, puts,
    async get(key) { return store.has(key) ? store.get(key).value : null; },
    async put(key, value, options) { puts.push({ key, options }); store.set(key, { value, options }); },
    async list({ prefix }) {
      return { keys: [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true };
    },
  };
}

const T0 = 1_792_000_000_000 - (1_792_000_000_000 % WINDOW_MS); // 窓の頭
const WEBHOOK = "https://hooks.slack.example/services/T000/B000/xxxxxxxx";
const jwt = (sub) => `x.${Buffer.from(JSON.stringify({ sub })).toString("base64url")}.y`;
const fastSleep = async () => {};

function monitor(options = {}) {
  return createSecurityMonitor({ sleep: fastSleep, ...options });
}

test("thresholds have safe defaults and are configurable via env", () => {
  assert.deepEqual(thresholdsFrom({}), { authFailuresPerWindow: 200, rateLimitedPerWindow: 50, idWalkDistinctPerWindow: 30, dedupeSeconds: 3600 });
  assert.deepEqual(thresholdsFrom({
    SECURITY_ALERT_AUTH_FAILURES_PER_5M: "10", SECURITY_ALERT_RATE_LIMITED_PER_5M: "5",
    SECURITY_ALERT_ID_WALK_DISTINCT_PER_5M: "3", SECURITY_ALERT_DEDUPE_SECONDS: "120",
  }), { authFailuresPerWindow: 10, rateLimitedPerWindow: 5, idWalkDistinctPerWindow: 3, dedupeSeconds: 120 });
  // 不正値は既定値へ
  assert.equal(thresholdsFrom({ SECURITY_ALERT_AUTH_FAILURES_PER_5M: "-1" }).authFailuresPerWindow, 200);
  assert.equal(thresholdsFrom({ SECURITY_ALERT_RATE_LIMITED_PER_5M: "abc" }).rateLimitedPerWindow, 50);
});

test("idTargetOf picks numeric ids and uuids under /api/v1 only", () => {
  assert.equal(idTargetOf("/api/v1/documents/42"), "documents/42");
  assert.equal(idTargetOf("/api/v1/projects/7/tasks"), "projects/7");
  assert.equal(idTargetOf("/api/v1/channels/0000AAAA-0000-4000-8000-000000000001/memos"), "channels/0000aaaa-0000-4000-8000-000000000001");
  assert.equal(idTargetOf("/api/v1/documents"), null);
  assert.equal(idTargetOf("/up"), null);
  for (const slug of ["ExampleShareToken1234567", "42", "0000aaaa-0000-4000-8000-000000000001"]) {
    assert.equal(idTargetOf(`/api/v1/public/shares/${slug}`),null);
    assert.equal(idTargetOf(`/api/v1/public/shares/${slug}/comments`),null);
  }
});

test("actor keys are hashed: unverified subjects do not split an IP", async () => {
  const headers = { "cf-connecting-ip": "203.0.113.9", authorization: `Bearer ${jwt("4a3118f7-sub")}` };
  const byIp = await actorKeyFor(new Request("https://w.test/api/v1/me", { headers }));
  const otherSub = await actorKeyFor(new Request("https://w.test/api/v1/me", { headers: { ...headers, authorization: `Bearer ${jwt("other-sub")}` } }));
  assert.equal(byIp, otherSub);
  assert.match(byIp, /^ip:[0-9a-f]{12}$/);
  assert.equal(byIp.includes("203.0.113.9"), false);
  const byUser = await actorKeyFor(new Request("https://w.test/api/v1/me", { headers }), "4a3118f7-sub");
  assert.match(byUser, /^u:[0-9a-f]{12}$/);
  assert.equal(byUser.includes("4a3118f7"), false);
  assert.notEqual(byUser, byIp);
  const forwarded = await actorKeyFor(new Request("https://w.test/api/v1/me", {
    headers: { "cf-connecting-ip": "203.0.113.9", "x-forwarded-for": "192.0.2.55, 198.51.100.1" },
  }));
  assert.equal(forwarded, byIp);
});

test("normal traffic does not write to KV; only threshold steps do (free-tier friendly)", async () => {
  const kv = memoryKv();
  const env = { SECURITY_MONITOR_KV: kv };
  const observed = monitor({ isolateId: "iso1", now: () => T0 + 1000 });
  for (let i = 0; i < 19; i += 1) await observed.record(new Request("https://w.test/api/v1/me"), 401, env);
  for (let i = 0; i < 50; i += 1) await observed.record(new Request("https://w.test/api/v1/me"), 200, env);
  assert.equal(kv.puts.length, 0, "20 件（しきい値の 10%）未満は書かない");
  await observed.record(new Request("https://w.test/api/v1/me"), 403, env);
  const authPuts = kv.puts.filter((p) => p.key.includes(":auth_failures:"));
  assert.equal(authPuts.length, 1);
  assert.equal(authPuts[0].key, `sec:${windowOf(T0)}:auth_failures:iso1`);
  assert.ok(authPuts[0].options.expirationTtl > 0);
});

test("auth failure spike across isolates triggers one Slack alert, then dedupes for an hour", async () => {
  const inner = memoryKv();
  const env = { SECURITY_MONITOR_KV: inner, SECURITY_ALERT_SLACK_WEBHOOK_URL: WEBHOOK };
  for (const iso of ["a", "b"]) {
    const m = monitor({ isolateId: iso, now: () => T0 + 10_000 });
    const viewEnv = { ...env, SECURITY_MONITOR_KV: kvView(inner) };
    for (let i = 0; i < 100; i += 1) await m.record(new Request("https://w.test/api/v1/me"), 401, viewEnv);
  }
  assert.equal(storedCount(inner, "auth_failures"), 200);
  const sent = [];
  const fetchImpl = async (url, init) => { sent.push({ url, body: JSON.parse(init.body) }); return new Response("ok"); };
  const nextTick = T0 + WINDOW_MS + 1000; // 次の窓で直前の窓を集計
  const first = await runSecurityAlerts(env, nextTick, fetchImpl);
  assert.deepEqual(first.sent, ["auth_failures"]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, WEBHOOK);
  assert.match(sent[0].body.text, /401\/403 が 200 件/);
  // 同じ種類は抑止
  const second = await runSecurityAlerts(env, nextTick, fetchImpl);
  assert.deepEqual(second.sent, []);
  assert.deepEqual(second.suppressed, ["auth_failures"]);
  assert.equal(sent.length, 1);
  const dedupe = inner.puts.find((p) => p.key === "sec:dedupe:auth_failures");
  assert.equal(dedupe.options.expirationTtl, 3600);
});

test("an auth burst across isolates still sums before the flush", async () => {
  const inner = memoryKv();
  const env = { SECURITY_MONITOR_KV: inner, SECURITY_ALERT_SLACK_WEBHOOK_URL: WEBHOOK };
  for (const iso of ["a", "b"]) {
    const m = monitor({ isolateId: iso, now: () => T0 + 10_000 });
    await burst(m, 100, new Request("https://w.test/api/v1/me"), 401, { ...env, SECURITY_MONITOR_KV: kvView(inner) });
  }
  assert.equal(storedCount(inner, "auth_failures"), 200);
  const result = await runSecurityAlerts(env, T0 + WINDOW_MS + 1000, async () => new Response("ok"));
  assert.deepEqual(result.sent, ["auth_failures"]);
});

test("429 spike alerts at 50; below threshold stays quiet", async () => {
  const kv = memoryKv();
  const env = { SECURITY_MONITOR_KV: kv, SECURITY_ALERT_SLACK_WEBHOOK_URL: WEBHOOK };
  const m = monitor({ isolateId: "x", now: () => T0 });
  for (let i = 0; i < 49; i += 1) await m.record(new Request("https://w.test/api/v1/posts"), 429, env);
  const quiet = await runSecurityAlerts(env, T0 + WINDOW_MS, async () => new Response("ok"));
  assert.deepEqual(quiet.sent, []);
  await m.record(new Request("https://w.test/api/v1/posts"), 429, env);
  const loud = await runSecurityAlerts(env, T0 + WINDOW_MS, async () => new Response("ok"));
  assert.deepEqual(loud.sent, ["rate_limited"]);
});

test("ID walking by one actor triggers an alert with a hashed actor only", async () => {
  const kv = memoryKv();
  const env = { SECURITY_MONITOR_KV: kv, SECURITY_ALERT_SLACK_WEBHOOK_URL: WEBHOOK };
  const m = monitor({ isolateId: "x", now: () => T0 });
  const headers = { "cf-connecting-ip": "198.51.100.77" };
  for (let id = 1; id <= 29; id += 1) await m.record(new Request(`https://w.test/api/v1/documents/${id}`, { headers }), 404, env);
  // 同じ ID の繰り返しは数えない
  for (let i = 0; i < 10; i += 1) await m.record(new Request("https://w.test/api/v1/documents/1", { headers }), 404, env);
  assert.equal(kv.puts.filter((p) => p.key.includes(":id_walk:")).length, 0);
  await m.record(new Request("https://w.test/api/v1/documents/30", { headers }), 404, env);
  assert.equal(kv.puts.filter((p) => p.key.includes(":id_walk:")).length, 1);
  // 別の利用者は別勘定
  await m.record(new Request("https://w.test/api/v1/documents/31", { headers: { "cf-connecting-ip": "192.0.2.1" } }), 404, env);

  const sent = [];
  const result = await runSecurityAlerts(env, T0 + WINDOW_MS, async (_url, init) => { sent.push(JSON.parse(init.body).text); return new Response("ok"); });
  assert.deepEqual(result.sent, ["id_walk"]);
  assert.match(sent[0], /ID の大量たどり: 1 主体/);
  assert.match(sent[0], /ip:[0-9a-f]{12}（30 件）/);
  assert.equal(sent[0].includes("198.51.100.77"), false);
});

test("missing webhook skips sending safely and never logs the URL", async () => {
  const kv = memoryKv();
  const env = { SECURITY_MONITOR_KV: kv };
  const m = monitor({ isolateId: "x", now: () => T0 });
  for (let i = 0; i < 200; i += 1) await m.record(new Request("https://w.test/api/v1/me"), 401, env);
  const logs = [];
  const original = { warn: console.warn, error: console.error };
  console.warn = (...args) => logs.push(JSON.stringify(args));
  console.error = (...args) => logs.push(JSON.stringify(args));
  let called = false;
  try {
    const result = await runSecurityAlerts(env, T0 + WINDOW_MS, async () => { called = true; return new Response("ok"); });
    assert.equal(result.skipped_no_webhook, true);
    assert.deepEqual(result.sent, []);
  } finally {
    console.warn = original.warn;
    console.error = original.error;
  }
  assert.equal(called, false);
  assert.equal(kv.store.has("sec:dedupe:auth_failures"), false, "送っていないので抑止キーも書かない");
  assert.equal(logs.some((l) => l.includes("hooks.slack")), false);
});

test("a failed delivery is logged without the URL and is retried next tick (no dedupe written)", async () => {
  const kv = memoryKv();
  const env = { SECURITY_MONITOR_KV: kv, SECURITY_ALERT_SLACK_WEBHOOK_URL: WEBHOOK };
  const m = monitor({ isolateId: "x", now: () => T0 });
  for (let i = 0; i < 50; i += 1) await m.record(new Request("https://w.test/x"), 429, env);
  const logs = [];
  const original = console.error;
  console.error = (...args) => logs.push(JSON.stringify(args));
  try {
    const failed = await runSecurityAlerts(env, T0 + WINDOW_MS, async () => new Response("no", { status: 500 }));
    assert.deepEqual(failed.sent, []);
  } finally {
    console.error = original;
  }
  assert.equal(logs.some((l) => l.includes("hooks.slack") || l.includes(WEBHOOK)), false);
  assert.equal(kv.store.has("sec:dedupe:rate_limited"), false);
  const retried = await runSecurityAlerts(env, T0 + (2 * WINDOW_MS), async () => new Response("ok"));
  assert.deepEqual(retried.sent, ["rate_limited"]);
});

test("without the KV binding nothing is recorded or sent", async () => {
  const m = monitor({ isolateId: "x", now: () => T0 });
  await m.record(new Request("https://w.test/api/v1/me"), 401, {});
  assert.equal(m._state(), null);
  const result = await runSecurityAlerts({ SECURITY_ALERT_SLACK_WEBHOOK_URL: WEBHOOK }, T0 + WINDOW_MS, async () => { throw new Error("must not send"); });
  assert.equal(result.status, "skipped_no_kv");
});

function rateLimitedKv(now) {
  const kv = memoryKv();
  const writtenAt = new Map();
  let rejected = 0;
  const put = kv.put.bind(kv);
  kv.put = async (key, value, options) => {
    const previous = writtenAt.get(key);
    if (previous != null && now() - previous < 1000) {
      rejected += 1;
      throw new Error("kv same-key write rate limit");
    }
    writtenAt.set(key, now());
    return put(key, value, options);
  };
  kv.rejected = () => rejected;
  return kv;
}

function storedCount(kv, kind) {
  let total = 0;
  for (const [key, entry] of kv.store) {
    const parts = key.split(":");
    if (parts[2] === kind) total += Number(entry.value) || 0;
  }
  return total;
}

async function burst(monitorApi, count, request, status, env) {
  const tasks = [];
  for (let i = 0; i < count; i += 1) tasks.push(monitorApi.record(request, status, env));
  await Promise.all(tasks);
}

test("a one-second auth burst survives a same-key KV rate limit and still alerts", async () => {
  const nowMs = T0;
  const kv = rateLimitedKv(() => nowMs);
  const env = { SECURITY_MONITOR_KV: kv, SECURITY_ALERT_SLACK_WEBHOOK_URL: WEBHOOK };
  const observed = monitor({ isolateId: "iso", now: () => nowMs });
  await burst(observed, 200, new Request("https://w.test/api/v1/me"), 401, env);
  assert.equal(kv.rejected(), 0);
  assert.equal(kv.puts.filter((p) => p.key.includes(":auth_failures:")).length, 1);
  assert.equal(storedCount(kv, "auth_failures"), 200);
  const result = await runSecurityAlerts(env, T0 + WINDOW_MS, async () => new Response("ok"));
  assert.deepEqual(result.sent, ["auth_failures"]);
});

test("a 20020 auth burst in one window stays within a handful of KV writes", async () => {
  const nowMs = T0;
  const kv = rateLimitedKv(() => nowMs);
  const env = { SECURITY_MONITOR_KV: kv, SECURITY_ALERT_SLACK_WEBHOOK_URL: WEBHOOK };
  const observed = monitor({ isolateId: "iso", now: () => nowMs });
  await burst(observed, 20020, new Request("https://w.test/api/v1/me"), 401, env);
  assert.equal(kv.rejected(), 0);
  assert.equal(kv.puts.filter((p) => p.key.includes(":auth_failures:")).length, 1);
  assert.equal(storedCount(kv, "auth_failures"), 20020);
  const result = await runSecurityAlerts(env, T0 + WINDOW_MS, async () => new Response("ok"));
  assert.deepEqual(result.sent, ["auth_failures"]);
});

test("sequential checkpoints use a new key when the same key was just written", async () => {
  const nowMs = T0;
  const kv = rateLimitedKv(() => nowMs);
  const env = { SECURITY_MONITOR_KV: kv, SECURITY_ALERT_SLACK_WEBHOOK_URL: WEBHOOK };
  const observed = monitor({ isolateId: "iso", now: () => nowMs });
  for (let i = 0; i < 200; i += 1) await observed.record(new Request("https://w.test/api/v1/me"), 401, env);
  assert.equal(kv.rejected(), 0);
  assert.equal(kv.puts.filter((p) => p.key.includes(":auth_failures:")).length, 10);
  assert.equal(storedCount(kv, "auth_failures"), 200);
  const result = await runSecurityAlerts(env, T0 + WINDOW_MS, async () => new Response("ok"));
  assert.deepEqual(result.sent, ["auth_failures"]);
});

test("a rejected KV write is retried with the coalesced count", async () => {
  const kv = memoryKv();
  let failures = 1;
  const put = kv.put.bind(kv);
  kv.put = async (key, value, options) => {
    if (failures > 0 && key.includes(":auth_failures:")) {
      failures -= 1;
      throw new Error("kv unavailable");
    }
    return put(key, value, options);
  };
  const env = { SECURITY_MONITOR_KV: kv, SECURITY_ALERT_SLACK_WEBHOOK_URL: WEBHOOK };
  const observed = monitor({ isolateId: "iso", now: () => T0 });
  await burst(observed, 200, new Request("https://w.test/api/v1/me"), 401, env);
  assert.equal(storedCount(kv, "auth_failures"), 200);
  const result = await runSecurityAlerts(env, T0 + WINDOW_MS, async () => new Response("ok"));
  assert.deepEqual(result.sent, ["auth_failures"]);
});

test("counts that arrive while a KV write is in flight are still persisted", async () => {
  const kv = memoryKv();
  const env = { SECURITY_MONITOR_KV: kv, SECURITY_ALERT_SLACK_WEBHOOK_URL: WEBHOOK };
  const observed = monitor({ isolateId: "iso", now: () => T0 });
  const request = new Request("https://w.test/api/v1/me");
  const extras = [];
  let injected = false;
  const put = kv.put.bind(kv);
  kv.put = async (key, value, options) => {
    if (!injected && key.includes(":auth_failures:")) {
      injected = true;
      for (let i = 0; i < 180; i += 1) extras.push(observed.record(request, 401, env));
    }
    return put(key, value, options);
  };
  await burst(observed, 20, request, 401, env);
  await Promise.all(extras);
  assert.equal(observed._state().counts.auth_failures, 200);
  assert.equal(storedCount(kv, "auth_failures"), 200);
  assert.equal(observed._state().flush, null);
  const result = await runSecurityAlerts(env, T0 + WINDOW_MS, async () => new Response("ok"));
  assert.deepEqual(result.sent, ["auth_failures"]);
});

test("a day of crons lists KV once per run and stays inside the free daily quota", async () => {
  const kv = memoryKv();
  let lists = 0;
  const prefixes = [];
  const list = kv.list.bind(kv);
  kv.list = async (options) => {
    lists += 1;
    prefixes.push(options.prefix);
    return list(options);
  };
  const env = { SECURITY_MONITOR_KV: kv, SECURITY_ALERT_SLACK_WEBHOOK_URL: WEBHOOK };
  await kv.put(`sec:${windowOf(T0)}:rate_limited:a`, "50");
  const cronsPerDay = (24 * 60) / 5;
  const failed = await runSecurityAlerts(env, T0 + WINDOW_MS, async () => new Response("no", { status: 503 }));
  assert.deepEqual(failed.sent, []);
  let sentOnce = false;
  for (let i = 2; i <= cronsPerDay; i += 1) {
    const result = await runSecurityAlerts(env, T0 + (i * WINDOW_MS), async () => new Response("ok"));
    if (result.sent.includes("rate_limited")) sentOnce = true;
  }
  assert.equal(sentOnce, true);
  assert.equal(lists, cronsPerDay);
  assert.ok(lists <= 1000);
  assert.ok(prefixes.every((prefix) => prefix === "sec:"));
});

function kvView(inner) {
  return {
    get: (key) => inner.get(key),
    put: (key, value, options) => inner.put(key, value, options),
    list: (options) => inner.list(options),
  };
}

test("a single isolate stops before the free daily write cap and the cron reports the budget", async () => {
  const kv = memoryKv();
  let writes = 0;
  const put = kv.put.bind(kv);
  kv.put = async (key, value, options) => {
    if (writes >= 1000) throw new Error("daily write limit");
    writes += 1;
    return put(key, value, options);
  };
  const env = { SECURITY_MONITOR_KV: kv, SECURITY_ALERT_SLACK_WEBHOOK_URL: WEBHOOK };
  const start = Date.UTC(2026, 9, 14);
  let t = start;
  const observed = monitor({ isolateId: "iso", now: () => t });
  const request = new Request("https://w.test/api/v1/me");
  for (let w = 0; w < 101; w += 1) {
    t = start + (w * WINDOW_MS);
    for (let i = 0; i < 200; i += 1) await observed.record(request, 401, env);
  }
  assert.ok(writes < 1000, `writes=${writes}`);
  const first = windowOf(start);
  const last = windowOf(start + (100 * WINDOW_MS));
  let firstTotal = 0;
  let lastTotal = 0;
  for (const [key, entry] of kv.store) {
    const parts = key.split(":");
    if (parts[2] !== "auth_failures") continue;
    if (Number(parts[1]) === first) firstTotal += Number(entry.value) || 0;
    if (Number(parts[1]) === last) lastTotal += Number(entry.value) || 0;
  }
  assert.equal(firstTotal, 200);
  assert.ok(lastTotal < 200, `last=${lastTotal}`);
  assert.equal([...kv.store.keys()].some((key) => key.startsWith("sec:degraded:")), true);
  const result = await runSecurityAlerts(env, t + WINDOW_MS, async () => new Response("ok"));
  assert.ok(result.sent.includes("write_budget"));
  assert.equal(result.sent.includes("auth_failures"), false);
});

test("hitting the daily put budget stops later windows and the cron reports it", async () => {
  const kv = memoryKv();
  const env = { SECURITY_MONITOR_KV: kv, SECURITY_ALERT_SLACK_WEBHOOK_URL: WEBHOOK, SECURITY_ALERT_DAILY_PUTS: "8" };
  let t = T0;
  const observed = monitor({ isolateId: "iso", now: () => t });
  const logs = [];
  const original = console.warn;
  console.warn = (...args) => logs.push(JSON.stringify(args));
  try {
    for (let w = 0; w < 8; w += 1) {
      t = T0 + (w * WINDOW_MS);
      for (let i = 0; i < 200; i += 1) await observed.record(new Request("https://w.test/api/v1/me"), 401, env);
    }
  } finally {
    console.warn = original;
  }
  const day = new Date(T0).toISOString().slice(0, 10);
  assert.ok(logs.some((line) => line.includes("daily kv write budget reached")));
  assert.equal([...kv.store.keys()].some((key) => key.startsWith(`sec:degraded:${day}`)), true);
  assert.ok(kv.puts.length <= 8);
  const before = storedCount(kv, "auth_failures");
  t += WINDOW_MS;
  for (let i = 0; i < 200; i += 1) await observed.record(new Request("https://w.test/api/v1/me"), 401, env);
  assert.equal(storedCount(kv, "auth_failures"), before);
  const sent = [];
  const result = await runSecurityAlerts(env, t + WINDOW_MS, async (_url, init) => {
    sent.push(JSON.parse(init.body).text);
    return new Response("ok");
  });
  assert.ok(result.sent.includes("write_budget"));
  assert.equal(sent.some((text) => text.includes(day)), true);
  assert.equal(sent.some((text) => text.includes("hooks.slack")), false);
});

test("two isolates share the daily write budget", async () => {
  const inner = memoryKv();
  const env = { SECURITY_ALERT_SLACK_WEBHOOK_URL: WEBHOOK, SECURITY_ALERT_DAILY_PUTS: "6" };
  const ma = monitor({ isolateId: "aaaa", now: () => T0 });
  const mb = monitor({ isolateId: "bbbb", now: () => T0 });
  const request = new Request("https://w.test/api/v1/me");
  const viewA = { ...env, SECURITY_MONITOR_KV: kvView(inner) };
  const viewB = { ...env, SECURITY_MONITOR_KV: kvView(inner) };
  for (let i = 0; i < 200; i += 1) await ma.record(request, 401, viewA);
  for (let i = 0; i < 200; i += 1) await mb.record(request, 401, viewB);
  const bKeys = [...inner.store.keys()].filter((key) => key.includes(":auth_failures:bbbb"));
  assert.equal(bKeys.length, 0);
  assert.ok(inner.puts.length <= 6, `puts=${inner.puts.length}`);
  assert.equal([...inner.store.keys()].some((key) => key.startsWith("sec:degraded:")), true);
});

test("eight isolates stop on their own share and a later window stores nothing", async () => {
  const inner = memoryKv();
  const env = { SECURITY_ALERT_SLACK_WEBHOOK_URL: WEBHOOK, SECURITY_ALERT_DAILY_PUTS: "40" };
  let nowMs = T0;
  const actors = Array.from({ length: 8 }, (_v, i) => ({
    observed: monitor({ isolateId: `iso${i}`, now: () => nowMs }),
    kv: kvView(inner),
  }));
  const request = new Request("https://w.test/api/v1/me");
  for (let w = 0; w < 4; w += 1) {
    nowMs = T0 + (w * WINDOW_MS);
    await Promise.all(actors.map(async ({ observed, kv }) => {
      const viewEnv = { ...env, SECURITY_MONITOR_KV: kv };
      for (let i = 0; i < 20; i += 1) await observed.record(request, 401, viewEnv);
    }));
  }
  assert.ok(inner.puts.length <= 40, `puts=${inner.puts.length}`);
  assert.equal([...inner.store.keys()].some((key) => key.startsWith("sec:degraded:")), true);
  const before = storedCount(inner, "auth_failures");
  nowMs = T0 + (4 * WINDOW_MS);
  await Promise.all(actors.map(async ({ observed, kv }) => {
    const viewEnv = { ...env, SECURITY_MONITOR_KV: kv };
    for (let i = 0; i < 20; i += 1) await observed.record(request, 401, viewEnv);
  }));
  assert.equal(storedCount(inner, "auth_failures"), before);
});

test("a rejected accounting write stops count keys and marks the day", async () => {
  const kv = memoryKv();
  const put = kv.put.bind(kv);
  kv.put = async (key, value, options) => {
    if (key.includes(":puts:")) throw new Error("accounting rejected");
    return put(key, value, options);
  };
  const env = { SECURITY_MONITOR_KV: kv, SECURITY_ALERT_SLACK_WEBHOOK_URL: WEBHOOK };
  const observed = monitor({ isolateId: "iso", now: () => T0 });
  const request = new Request("https://w.test/api/v1/me");
  for (let i = 0; i < 200; i += 1) await observed.record(request, 401, env);
  assert.equal(storedCount(kv, "auth_failures"), 0);
  const day = new Date(T0).toISOString().slice(0, 10);
  assert.equal([...kv.store.keys()].some((key) => key.startsWith(`sec:degraded:${day}`)), true);
  for (let i = 0; i < 200; i += 1) await observed.record(request, 401, env);
  assert.equal(kv.puts.filter((p) => p.key.includes(":auth_failures:")).length, 0);
});

test("a degraded day suppresses repeat auth alerts and sends the budget notice once", async () => {
  const kv = memoryKv();
  const env = { SECURITY_MONITOR_KV: kv, SECURITY_ALERT_SLACK_WEBHOOK_URL: WEBHOOK };
  const day = new Date(T0).toISOString().slice(0, 10);
  const first = windowOf(T0);
  await kv.put(`sec:${first}:auth_failures:a`, "200");
  await kv.put(`sec:${first + 1}:auth_failures:a`, "200");
  await kv.put(`sec:${first + 2}:auth_failures:a`, "200");
  await kv.put(`sec:degraded:${day}:iso`, "1");
  let authSends = 0;
  let budgetSends = 0;
  for (let tick = 1; tick <= 3; tick += 1) {
    await runSecurityAlerts(env, T0 + (tick * WINDOW_MS), async (_url, init) => {
      const text = JSON.parse(init.body).text;
      if (text.includes("401/403")) authSends += 1;
      if (text.includes("日次書き込み上限")) budgetSends += 1;
      return new Response("ok");
    });
  }
  assert.equal(authSends, 0);
  assert.equal(budgetSends, 1);
});

test("replaced isolates reserve each put before the next isolate starts", async () => {
  const inner = memoryKv();
  let writes = 0;
  const put = inner.put.bind(inner);
  inner.put = async (key, value, options) => {
    if (writes >= 1000) throw new Error("daily write limit");
    writes += 1;
    return put(key, value, options);
  };
  const env = { SECURITY_ALERT_SLACK_WEBHOOK_URL: WEBHOOK, SECURITY_ALERT_DAILY_PUTS: "40" };
  const start = Date.UTC(2026, 9, 14);
  const request = new Request("https://w.test/api/v1/me");
  for (let n = 0; n < 20; n += 1) {
    const nowMs = start + (n * 4 * 60 * 1000);
    const observed = monitor({ isolateId: `c${n}`, now: () => nowMs });
    const viewEnv = { ...env, SECURITY_MONITOR_KV: kvView(inner) };
    for (let i = 0; i < 20; i += 1) await observed.record(request, 401, viewEnv);
  }
  assert.ok(writes <= 40, `writes=${writes}`);
  assert.equal([...inner.store.keys()].some((key) => key.startsWith("sec:degraded:")), true);
  let reserved = 0;
  for (const [key, entry] of inner.store) {
    if (key.includes(":puts:")) reserved += Number(entry.value) || 0;
  }
  const dataPuts = inner.puts.filter((p) => !p.key.startsWith("sec:degraded:")).length;
  assert.ok(reserved >= dataPuts, `reserved=${reserved} dataPuts=${dataPuts}`);
});

test("a failed budget alert is retried on the next cron and then deduped", async () => {
  const kv = memoryKv();
  const env = { SECURITY_MONITOR_KV: kv, SECURITY_ALERT_SLACK_WEBHOOK_URL: WEBHOOK, SECURITY_ALERT_DAILY_PUTS: "40" };
  const start = Date.UTC(2026, 9, 14);
  let t = start;
  const observed = monitor({ isolateId: "iso", now: () => t });
  const request = new Request("https://w.test/api/v1/me");
  for (let w = 0; w < 8; w += 1) {
    t = start + (w * WINDOW_MS);
    for (let i = 0; i < 200; i += 1) await observed.record(request, 401, env);
  }
  assert.equal([...kv.store.keys()].some((key) => key.startsWith("sec:degraded:")), true);
  let attempts = 0;
  const failed = await runSecurityAlerts(env, t + WINDOW_MS, async () => {
    attempts += 1;
    return new Response("no", { status: 503 });
  });
  assert.equal(failed.sent.includes("write_budget"), false);
  assert.equal(kv.store.has("sec:dedupe:write_budget"), false);
  const retried = await runSecurityAlerts(env, t + (2 * WINDOW_MS), async () => {
    attempts += 1;
    return new Response("ok");
  });
  assert.ok(retried.sent.includes("write_budget"));
  assert.equal(attempts, 2);
  const again = await runSecurityAlerts(env, t + (3 * WINDOW_MS), async () => {
    attempts += 1;
    return new Response("ok");
  });
  assert.equal(again.sent.includes("write_budget"), false);
  assert.equal(attempts, 2);
});

test("a budget alert network error is retried on the next cron", async () => {
  const kv = memoryKv();
  const env = { SECURITY_MONITOR_KV: kv, SECURITY_ALERT_SLACK_WEBHOOK_URL: WEBHOOK };
  const day = new Date(T0).toISOString().slice(0, 10);
  await kv.put(`sec:degraded:${day}`, "1");
  let attempts = 0;
  const failed = await runSecurityAlerts(env, T0 + WINDOW_MS, async () => {
    attempts += 1;
    throw new Error("network down");
  });
  assert.equal(failed.sent.includes("write_budget"), false);
  assert.equal(kv.store.has("sec:dedupe:write_budget"), false);
  const retried = await runSecurityAlerts(env, T0 + (2 * WINDOW_MS), async () => {
    attempts += 1;
    return new Response("ok");
  });
  assert.ok(retried.sent.includes("write_budget"));
  assert.equal(attempts, 2);
});

test("a previous day's budget marker does not suppress the next day's auth alert", async () => {
  const kv = memoryKv();
  const env = { SECURITY_MONITOR_KV: kv, SECURITY_ALERT_SLACK_WEBHOOK_URL: WEBHOOK };
  const start = Date.UTC(2026, 9, 15);
  const yesterday = new Date(start - WINDOW_MS).toISOString().slice(0, 10);
  await kv.put(`sec:${windowOf(start)}:auth_failures:a`, "200");
  await kv.put(`sec:degraded:${yesterday}:iso`, "1");
  const result = await runSecurityAlerts(env, start + WINDOW_MS, async () => new Response("ok"));
  assert.deepEqual(result.sent, ["auth_failures"]);
});

test("rotating unverified subjects cannot split one IP's id walk", async () => {
  let authCalls = 0;
  const kv = memoryKv();
  const env = { SECURITY_MONITOR_KV: kv, SECURITY_ALERT_SLACK_WEBHOOK_URL: WEBHOOK };
  const observed = monitor({
    isolateId: "iso",
    now: () => T0,
    authenticateImpl: async () => { authCalls += 1; throw new Error("401 must not authenticate"); },
  });
  for (let id = 1; id <= 30; id += 1) {
    const headers = { "cf-connecting-ip": "198.51.100.77", authorization: `Bearer ${jwt(`fake-${id}`)}` };
    await observed.record(new Request(`https://w.test/api/v1/documents/${id}`, { headers }), 401, env);
  }
  assert.equal(authCalls, 0);
  const walks = kv.puts.filter((p) => p.key.includes(":id_walk:"));
  assert.equal(walks.length, 1);
  assert.match(walks[0].key, /:id_walk:ip:[0-9a-f]{12}$/);
  const sent = [];
  const result = await runSecurityAlerts(env, T0 + WINDOW_MS, async (_url, init) => {
    sent.push(JSON.parse(init.body).text);
    return new Response("ok");
  });
  assert.deepEqual(result.sent, ["id_walk"]);
  assert.equal(sent[0].includes("fake-"), false);
  assert.equal(sent[0].includes("198.51.100.77"), false);
});

test("verified sessions bucket by subject and a failed verification stays on one IP", async () => {
  const subject = "11111111-1111-4111-8111-111111111111";
  const headers = { "cf-connecting-ip": "203.0.113.9", authorization: `Bearer ${jwt("ignored")}` };
  const verified = monitor({
    isolateId: "v",
    now: () => T0,
    authenticateImpl: async () => ({ subject }),
  });
  await verified.record(new Request("https://w.test/api/v1/documents/1", { headers }), 404, {});
  await verified.record(new Request("https://w.test/api/v1/documents/2", { headers: { ...headers, authorization: `Bearer ${jwt("other")}` } }), 404, {});
  assert.equal(verified._state(), null, "KV が無いときは主体も積まない");

  const kv = memoryKv();
  const env = { SECURITY_MONITOR_KV: kv };
  const withKv = monitor({
    isolateId: "v",
    now: () => T0,
    authenticateImpl: async () => ({ subject }),
  });
  await withKv.record(new Request("https://w.test/api/v1/documents/1", { headers }), 404, env);
  await withKv.record(new Request("https://w.test/api/v1/documents/2", { headers: { ...headers, authorization: `Bearer ${jwt("other")}` } }), 404, env);
  const actors = [...withKv._state().actors.keys()];
  assert.equal(actors.length, 1);
  assert.match(actors[0], /^u:[0-9a-f]{12}$/);

  const failed = monitor({
    isolateId: "f",
    now: () => T0,
    authenticateImpl: async () => { throw new Error("bad token"); },
  });
  await failed.record(new Request("https://w.test/api/v1/documents/1", { headers }), 404, env);
  await failed.record(new Request("https://w.test/api/v1/documents/2", { headers: { ...headers, authorization: `Bearer ${jwt("zzz")}` } }), 404, env);
  const failedActors = [...failed._state().actors.keys()];
  assert.equal(failedActors.length, 1);
  assert.match(failedActors[0], /^ip:[0-9a-f]{12}$/);

  const on401 = await actorForObservation(
    new Request("https://w.test/api/v1/documents/3", { headers }),
    401,
    env,
    async () => { throw new Error("must not run"); },
  );
  assert.match(on401, /^ip:/);
});

test("a count that lands after the first cron is alerted on the next tick", async () => {
  const kv = memoryKv();
  const env = { SECURITY_MONITOR_KV: kv, SECURITY_ALERT_SLACK_WEBHOOK_URL: WEBHOOK };
  const early = await runSecurityAlerts(env, T0 + WINDOW_MS, async () => new Response("ok"));
  assert.deepEqual(early.sent, []);
  await kv.put(`sec:${windowOf(T0)}:auth_failures:late`, "200");
  const later = await runSecurityAlerts(env, T0 + (2 * WINDOW_MS), async () => new Response("ok"));
  assert.deepEqual(later.sent, ["auth_failures"]);
});

test("a sent window is not repeated after the dedupe key expires", async () => {
  const kv = memoryKv();
  const env = { SECURITY_MONITOR_KV: kv, SECURITY_ALERT_SLACK_WEBHOOK_URL: WEBHOOK, SECURITY_ALERT_DEDUPE_SECONDS: "60" };
  await kv.put(`sec:${windowOf(T0)}:auth_failures:a`, "200");
  const first = await runSecurityAlerts(env, T0 + WINDOW_MS, async () => new Response("ok"));
  assert.deepEqual(first.sent, ["auth_failures"]);
  kv.store.delete("sec:dedupe:auth_failures");
  const again = await runSecurityAlerts(env, T0 + (2 * WINDOW_MS), async () => new Response("ok"));
  assert.deepEqual(again.sent, []);
});

test("summaries only look at the previous complete window", async () => {
  const kv = memoryKv();
  await kv.put(`sec:${windowOf(T0)}:auth_failures:a`, "300");
  await kv.put(`sec:${windowOf(T0) + 1}:auth_failures:a`, "999");
  const summary = await summarizeWindow(kv, windowOf(T0));
  assert.equal(summary.auth_failures, 300);
  assert.equal(alertsFor(summary, DEFAULT_THRESHOLDS).length, 1);
});
