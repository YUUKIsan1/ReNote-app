import assert from "node:assert/strict";
import test from "node:test";
import { usageWindow, limits, bytes, limitNotice } from "../src/ai-usage.ts";

test("daily usage dates share the Tokyo reset and exactly thirty calendar days", () => {
  assert.deepEqual(usageWindow(Date.parse("2028-02-29T14:59:59.999Z")), {
    day: "2028-02-29",
    since: "2028-01-31",
    reset: "2028-02-29T15:00:00.000Z",
  });
  assert.deepEqual(usageWindow(Date.parse("2028-02-29T15:00:00Z")), {
    day: "2028-03-01",
    since: "2028-02-01",
    reset: "2028-03-01T15:00:00.000Z",
  });
  assert.equal(usageWindow(Date.parse("2026-12-31T15:00:00Z")).since, "2026-12-03");
  assert.equal(bytes("文😀"), 7);
});

test("daily usage limits accept zero, ignore invalid fields and keep seven safe defaults", () => {
  const base = limits({});
  assert.equal(Object.keys(base).length, 7);
  assert.ok(Object.values(base).every((n) => n >= 500));
  for (const invalid of ["", "{", "null", "[]"]) assert.deepEqual(limits({ AI_USAGE_DAILY_LIMITS: invalid }), base);
  const configured = limits({
    AI_USAGE_DAILY_LIMITS: JSON.stringify({ summary: 0, context: 12, parse: -1, embedding: 0.2, other: 4 }),
  });
  assert.deepEqual(configured, { ...base, summary: 0, context: 12 });
});

test("daily usage waits for neither completion writes nor failures, flushing numeric deltas once per request", async () => {
  const { collectUsage, finishUsage, usageWindow } = await import("../src/ai-usage.ts");
  const writes = [],
    scheduled = [];
  const env = { AI_USAGE_ENABLED: "true", HYPERDRIVE_WRITER: { connectionString: "mock" } };
  const ctx = { waitUntil: (p) => scheduled.push(p) };
  const db = async (_env, run) =>
    run({
      query: async (sql, values) => {
        if (sql.includes("UPDATE ai_usage_daily")) {
          writes.push(values);
          throw Error("unavailable");
        }
      },
    });
  assert.equal(collectUsage({ ...env, AI_USAGE_ENABLED: "false" }, ctx, db), undefined);
  const queue = collectUsage(env, ctx, db);
  const day = usageWindow().day;
  await finishUsage(
    {},
    queue.env,
    { counter: { owner: "1", subject: "test", kind: "parse", day }, start: Date.now() - 100 },
    9,
  );
  assert.deepEqual(scheduled, []);
  queue.flush();
  queue.flush();
  await Promise.all(scheduled);
  assert.equal(scheduled.length, 1);
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].slice(0, 4), ["1", day, "parse", 9]);
  assert.ok(writes[0][4] >= 100);
});

test("daily usage overrides apply only to the authenticated owner and valid kinds", () => {
  const env = {
    AI_USAGE_DAILY_LIMITS: JSON.stringify({
      parse: 20,
      request: 8,
      by_user: { 1: { parse: 0, request: -1 }, 2: { request: 30 } },
    }),
  };
  assert.equal(limits(env, "1").parse, 0);
  assert.equal(limits(env, "1").request, 8);
  assert.equal(limits(env, "2").parse, 20);
  assert.equal(limits(env, "2").request, 30);
  assert.deepEqual(limits(env, "3"), limits(env));
});

for (const failure of ["cancel before send", "cancel after send", "transport", "revoked", "provider"]) {
  test("daily usage MCP dispatch handles " + failure, async () => {
    const { useBotConnection } = await import("../src/bot-connections.ts");
    const { contextPackSchema, queryBotContextPack } = await import("../src/bot-context-pack.ts");
    const controller = new AbortController();
    const scopes = ["context:read"];
    const token = {
      scopes, subject: crypto.randomUUID(), connectionId: crypto.randomUUID(), clientId: "fixture",
      providerGrantId: "fixture", consentVersion: 1, expiresAt: Date.now() / 1000 + 600,
    };
    let pending = 0, committed = 0, sent = 0, reads = 0;
    const client = {
      async query(sql, args) {
        if (sql === "COMMIT") { committed += pending; pending = 0; }
        if (sql.startsWith("ROLLBACK")) pending = 0;
        if (sql.includes("SELECT u.id::text")) return { rows: [{ id: "1" }] };
        if (sql.includes("SELECT id::text, scopes FROM bot_connections"))
          return { rows: sent && failure === "revoked" ? [] : [{ scopes }] };
        if (sql.startsWith("SELECT left(title")) return { rows: [{ title:"旅費", installed:true, source_version:"1" }] };
        if (sql.includes(" AS safe")) return { rows: [{ safe:true }] };
        if (sql === "SHOW lock_timeout") return { rows: [{ lock_timeout:"2s" }] };
        if (sql.includes("INSERT INTO ai_usage_daily")) {
          if (args[2] === "embedding") {
            pending++;
            if (failure === "cancel before send") controller.abort();
          }
          return { rows: [{ calls:1, subject:token.subject }] };
        }
        if (sql.includes("AS match_rank")) { reads++; return { rows:[{ task_id:"7" }] }; }
        return { rowCount:1, rows:[] };
      },
    };
    const env = {
      AI_USAGE_ENABLED:"true", CONTEXT_SEMANTIC_ENABLED:"true", CONTEXT_QUEUE:{ send() {} },
      VECTORIZE:{ query:async () => ({ matches:[] }), upsert() {}, deleteByIds() {}, getByIds() {} },
      AI:{ async run() {
        sent++;
        if (failure === "cancel after send") controller.abort();
        if (failure === "provider") throw new Error("offline");
        return { data:[Array(1024).fill(1)] };
      } },
    };
    const input = contextPackSchema.parse({ scope:{ task_id:"7" } });
    const result = useBotConnection(client, token, scopes, async (actor, db) => {
      const request = queryBotContextPack(db, actor, input, false, env, controller.signal);
      // The tool can catch an error and send a failure response instead of throwing.
      if (failure === "cancel before send") return request.catch(() => "unavailable");
      const pack = await request;
      if (failure === "transport") throw new Error("response dropped");
      return pack;
    });
    if (failure === "provider") assert.equal((await result).scope.task_id, "7");
    else if (failure === "cancel before send") assert.equal(await result, "unavailable");
    else await assert.rejects(result, failure === "transport" ? /response dropped/ : undefined);
    assert.equal(sent, failure === "cancel before send" ? 0 : 1);
    assert.equal(committed, sent);
    assert.equal(reads, failure === "provider" || failure === "transport" ? 1 : 0);
  });
}

test("daily usage API returns the reserved Tokyo day even when the response crosses midnight", t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-31T14:59:59Z") });
  const meter = { ...usageWindow(), limited: true, start: Date.now() };
  t.mock.timers.tick(1000);
  assert.equal(usageWindow().day, "2027-01-01");
  assert.deepEqual(limitNotice(meter), { usage_limited: true, usage_day: "2026-12-31" });
  assert.deepEqual(limitNotice({ ...meter, limited: false, busy: true }), { usage_deferred: true });
  assert.deepEqual(limitNotice({ ...meter, limited: false }), {});
});
