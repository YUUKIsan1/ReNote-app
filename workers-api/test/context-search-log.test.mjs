import assert from "node:assert/strict";
import test from "node:test";
import { lookupSimilar, findSimilar } from "../src/context-embeddings.ts";
import { queryBotContextPack, contextPackSchema } from "../src/bot-context-pack.ts";
import { ContextPackTiming } from "../src/bot-mcp-observation.ts";
import { processContextTicket, dispatchContext } from "../src/context-index.ts";

const revision = crypto.randomUUID();
const vector = Array(1024).fill(0.25);
const never = () => new Promise(() => {});
function bindings() {
  return {
    CONTEXT_SEMANTIC_ENABLED: "true",
    CONTEXT_QUEUE: { send: async () => {} },
    AI: { run: async (_model, { text }) => ({ data: text.map(() => vector) }) },
    VECTORIZE: {
      query: async (_v, options) => {
        assert.match(options.namespace, /^owner-\d+$/);
        return { matches: [{ id: revision + ":3", score: 0.8 }] };
      },
      getByIds: async () => [], upsert: async () => ({ mutationId: "ok" }), deleteByIds: async () => ({ mutationId: "ok" }),
    },
  };
}

test("semantic lookup reports a distinct internal status for every outcome", async () => {
  const ok = await lookupSimilar(bindings(), "8", "予算");
  assert.equal(ok.status, "ok");
  assert.deepEqual(ok.matches, [{ revision, part: 3, score: 0.8 }]);
  assert.equal(ok.vector_rows, 1);
  assert.equal(ok.matched_revisions, 1);
  assert.ok(Number.isInteger(ok.embedding_ms) && ok.embedding_ms >= 0);
  assert.ok(Number.isInteger(ok.vectorize_ms) && ok.vectorize_ms >= 0);

  const cases = [
    ["no_hits", { VECTORIZE: { ...bindings().VECTORIZE, query: async () => ({ matches: [] }) } }],
    ["no_hits", { VECTORIZE: { ...bindings().VECTORIZE, query: async () => ({ matches: [{ id: revision + ":0", score: 0.2 }] }) } }],
    ["not_configured", { CONTEXT_SEMANTIC_ENABLED: "false" }],
    ["disabled", { CONTEXT_SEMANTIC_ENABLED: "owner:9" }],
    ["not_configured", { AI: undefined }],
    ["not_configured", { VECTORIZE: undefined }],
    ["not_configured", { CONTEXT_QUEUE: undefined }],
    ["embedding_error", { AI: { run: async () => { throw Error("private provider body"); } } }],
    ["embedding_error", { AI: { run: async () => ({ data: [[1]] }) } }],
    ["vectorize_error", { VECTORIZE: { ...bindings().VECTORIZE, query: async () => { throw Error("private"); } } }],
  ];
  for (const [status, patch] of cases) {
    const result = await lookupSimilar({ ...bindings(), ...patch }, "8", "本文");
    assert.equal(result.status, status, JSON.stringify(patch.CONTEXT_SEMANTIC_ENABLED ?? ""));
    assert.deepEqual(result.matches, []);
    // Existing callers still receive the same empty list.
    assert.deepEqual(await findSimilar({ ...bindings(), ...patch }, "8", "本文"), []);
  }
  assert.equal((await lookupSimilar(bindings(), "8", "   ")).status, "empty_query");
  const noHits = await lookupSimilar({ ...bindings(), VECTORIZE: { ...bindings().VECTORIZE,
    query: async () => ({ matches: [{ id: revision + ":0", score: 0.2 }] }) } }, "8", "本文");
  assert.equal(noHits.vector_rows, 1);
  assert.equal(noHits.matched_revisions, 0);
});

test("malformed Vectorize responses are errors, not empty search results", async () => {
  const baseline = await packWith({});
  for (const response of [null, {}, { matches: 1 }, { matches: null }]) {
    const env = bindings();
    env.VECTORIZE.query = async () => response;
    const lookup = await lookupSimilar(env, "8", "旅費");
    assert.equal(lookup.status, "vectorize_error");
    assert.equal(lookup.vector_rows, null);
    assert.equal(lookup.matched_revisions, 0);
    assert.deepEqual(await findSimilar(env, "8", "旅費"), []);
    const { pack, logs } = await packWith(env);
    assert.equal(JSON.parse(logs[0][0]).semantic_status, "vectorize_error");
    assert.deepEqual(pack, baseline.pack);
  }
});

test("semantic lookup separates embedding and Vectorize timeouts", async () => {
  const slowEmbed = await lookupSimilar({ ...bindings(), AI: { run: never } }, "8", "本文");
  assert.equal(slowEmbed.status, "embedding_timeout");
  assert.ok(slowEmbed.embedding_ms >= 1100);
  assert.equal(slowEmbed.vectorize_ms, null);
  const slowQuery = await lookupSimilar({ ...bindings(), VECTORIZE: { ...bindings().VECTORIZE, query: never } }, "8", "本文");
  assert.equal(slowQuery.status, "vectorize_timeout");
  assert.ok(slowQuery.vectorize_ms >= 500);
  assert.ok(Number.isInteger(slowQuery.embedding_ms));
  assert.deepEqual(slowQuery.matches, []);
});

const actor = { kind: "bot", userId: "12", subject: crypto.randomUUID(), connectionId: crypto.randomUUID(),
  scopes: ["bot_requests:read", "context:read"] };
const secretQuery = "ホテル代の上限とレシートの送り先";
function fakeDb({ installed = true, countsFail = false } = {}) {
  const calls = [];
  return { calls, async query(sql, params) {
    calls.push(sql);
    if (sql.includes("AS installed")) return { rows: [{ title: "秘密の題名", instruction: secretQuery, request_mode: null,
      document_id: null, task_id: "7", project_id: "4", source_version: "1", request_version: null, draft_versions: true, installed }] };
    if (sql.includes("AS safe")) return { rows: [{ safe: true }] };
    if (sql.includes("a.source_version=$7")) return {rows:[{}]};
    if (sql.includes("SAVEPOINT")) return { rows: [] };
    if (sql.includes("AS unindexed")) {
      if (countsFail) throw Error("permission denied for private");
      return { rows: [{ not_ready: 1, failed: 0, stale_revision: 2, unindexed: 3 }] };
    }
    if (sql.includes("AS match_rank")) return { rows: [
      { task_id: "7", project_id: "4", request_id: null, operation: null, kind: "task", id: "7", title: "秘密の題名",
        updated_at: "2026-12-08T12:34:56.000Z", previous: false, reason: "対象のタスク", body: "依頼の本文", clipped: false },
      { task_id: "7", project_id: "4", request_id: null, operation: null, kind: "memo", id: "9", title: "メモ",
        updated_at: "2026-12-08T12:34:56.000Z", previous: false, reason: "文字の一致",
        body: "ホテル代の上限とレシートの送り先を書いたメモ", clipped: false },
    ] };
    return { rows: [], params };
  } };
}

async function packWith(env, options) {
  const logs = [];
  const info = console.info;
  console.info = (...args) => logs.push(args);
  try {
    const db = fakeDb(options);
    const pack = await queryBotContextPack(db, actor, contextPackSchema.parse({ scope: { task_id: "7" }, query: secretQuery }), false, env);
    return { pack, logs, db };
  } finally { console.info = info; }
}

test("each context pack logs one content-free semantic search line and keeps keyword results", async () => {
  const failing = { ...bindings(), VECTORIZE: { ...bindings().VECTORIZE, query: async () => { throw Error("private"); } } };
  const baseline = await packWith({});
  for (const [status, env] of [["not_configured", {}], ["vectorize_error", failing],
    ["embedding_timeout", { ...bindings(), AI: { run: never } }], ["ok", bindings()]]) {
    const { pack, logs } = await packWith(env);
    assert.equal(logs.length, 1);
    assert.equal(logs[0].length, 1);
    const line = JSON.parse(logs[0][0]);
    assert.equal(line.event, "context_search");
    assert.equal(line.semantic_status, status);
    assert.deepEqual(Object.keys(line).sort(), ["embedding_ms", "event", "index_failed", "index_not_ready",
      "index_stale_revision", "index_unindexed", "items", "matched_revisions", "semantic_candidates",
      "semantic_items", "semantic_status", "vector_rows", "vectorize_ms"]);
    assert.equal(line.index_not_ready, 1);
    assert.equal(line.index_stale_revision, 2);
    assert.equal(line.index_unindexed, 3);
    const text = logs[0][0];
    for (const secret of [secretQuery, "ホテル代", "秘密の題名", "依頼の本文", "メモ", actor.subject, actor.connectionId, "private"]) {
      assert.ok(!text.includes(secret), secret);
    }
    // The response shape is unchanged and never carries the status.
    assert.deepEqual(Object.keys(pack).sort(), ["budget", "items", "pack_version", "previous_draft", "request", "scope", "truncated"]);
    assert.ok(pack.items.some(item => item.kind === "memo" && item.id === "9"));
    if (status !== "ok") assert.deepEqual(pack, baseline.pack);
  }
  const missing = await packWith(bindings(), { installed: false });
  assert.equal(JSON.parse(missing.logs[0][0]).semantic_status, "not_installed");
  assert.equal(JSON.parse(missing.logs[0][0]).index_unindexed, null);
  const broken = await packWith(bindings(), { countsFail: true });
  assert.equal(JSON.parse(broken.logs[0][0]).index_not_ready, null);
  assert.ok(broken.db.calls.includes("ROLLBACK TO SAVEPOINT context_optional"));
  assert.deepEqual(broken.pack.items.map(i => i.id), baseline.pack.items.map(i => i.id));
});

test("context counts run while embedding, after authorization and before ranking", async () => {
  const db=fakeDb(), env=bindings(), query=db.query;
  let finish;
  const pending=new Promise(resolve=>{finish=resolve});
  const order=[];
  env.AI.run=async()=>{
    order.push("embedding");
    await pending;
    return {data:[vector]};
  };
  db.query=async(sql,params)=>{
    if (sql.includes("AS safe")) order.push("checked");
    if (sql.includes("AS unindexed")) {
      order.push("count");
      finish();
    }
    if (sql.includes("AS match_rank")) order.push("rank");
    return query(sql,params);
  };
  const {info}=await capture(()=>queryBotContextPack(db,actor,contextPackSchema.parse({scope:{task_id:"7"}}),false,env));
  assert.deepEqual(order,["checked","embedding","count","rank"]);
  assert.equal(info[0].semantic_status,"ok");
});

function ticketDb(steps) {
  const queries = [];
  return { queries, async query(sql, params) {
    queries.push(sql);
    if (/^(BEGIN|COMMIT|ROLLBACK|SET LOCAL)/.test(sql)) return { rows: [], rowCount: 0 };
    for (const [pattern, result] of steps) if (sql.includes(pattern)) return typeof result === "function" ? result(params) : result;
    return { rows: [], rowCount: 0 };
  } };
}

async function capture(fn) {
  const info = [], error = [];
  const oi = console.info, oe = console.error;
  console.info = (...a) => info.push(a);
  console.error = (...a) => error.push(a);
  try { await fn(); } finally { console.info = oi; console.error = oe; }
  return { info: info.map(a => a.length === 1 && typeof a[0] === "string" ? JSON.parse(a[0]) : a), error };
}

const work = { revision: crypto.randomUUID(), lease: crypto.randomUUID() };
const jobRow = (patch = {}) => ({ ...work, owner_id: "8", kind: "memo", source_id: "77", action: "index", position: 0,
  reserved: 8, written: 0, uncertain: false, rechecking: false, checked_through: 0, deletion_pending: false,
  source_version: null, attempts: 2, queued_ms: 1500, ...patch });

for (const action of ["index", "delete"]) {
  test(`the ${action} attempt counts the first transaction once`, async t => {
    let now = 0;
    t.mock.method(performance, "now", () => now);
    const env = bindings();
    const job = jobRow({action, reserved: 1, written: 1, checked_through: 1, queued_ms: 1200});
    const db = ticketDb([
      ["SET written=reserved", () => {
        if (action === "delete") return {rowCount: 0};
        now += 200;
        return {rowCount: 1};
      }],
      ["SELECT revision,position,reserved,written", {rows: [job]}],
      ["FOR UPDATE", {rows: [job]}],
      ["FROM memos s", {rows: [{version: "5", body: "本文"}]}],
    ]);
    let removed = false;
    env.VECTORIZE.getByIds = async ids => {
      if (removed) return [];
      now += 200;
      return ids.map(id => ({id}));
    };
    env.VECTORIZE.upsert = env.VECTORIZE.deleteByIds = async () => {
      removed = action === "delete";
      now += 30;
      return {mutationId: "ok"};
    };
    const {info: [line]} = await capture(() => processContextTicket(db, env, work));
    assert.equal(line.outcome, action === "index" ? "ready" : "removed");
    assert.equal(line.duration_ms, 230);
    assert.equal(line.completed_ms, 1230);
    assert.equal(line.queued_ms, 1000);
    assert.equal(line.started_ms, 1000);
  });
}

test("index attempts log outcome, reason, attempt number and queue timing without identifiers", async t => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const env = bindings();
  env.VECTORIZE.upsert = async () => { now += 77; return {mutationId: "ok"}; };
  const ready = ticketDb([
    ["SET written=reserved", { rows: [], rowCount: 1 }],
    ["FOR UPDATE", { rows: [jobRow()], rowCount: 1 }],
    ["FROM memos s", { rows: [{ version: "5", title: null, body: "国内出張の宿泊費は1泊8,300円まで" }], rowCount: 1 }],
  ]);
  let logs = await capture(() => processContextTicket(ready, env, work));
  assert.equal(logs.info.length, 1);
  const line = logs.info[0];
  assert.equal(line.event, "context_index.attempt");
  assert.equal(line.outcome, "ready");
  assert.equal(line.reason, "ok");
  assert.equal(line.attempt, 2);
  assert.equal(line.job_action, "index");
  assert.equal(line.kind, "memo");
  assert.equal(line.queued_ms, 1500);
  assert.equal(line.started_ms, 1500);
  assert.equal(line.duration_ms, 77);
  assert.equal(line.completed_ms, 1577);
  assert.deepEqual(Object.keys(line).sort(), ["attempt", "completed_ms", "duration_ms", "event", "job_action", "kind",
    "outcome", "queued_ms", "reason", "started_ms"]);
  const text = Object.values(line).filter(value => typeof value === "string").join("\n");
  for (const secret of [work.revision, work.lease, "宿泊費", "77"]) assert.ok(!text.includes(secret), secret);

  const failing = { ...env, AI: { run: async () => { throw Error("private provider body"); } } };
  const retry = ticketDb([
    ["SET written=reserved", { rows: [], rowCount: 1 }],
    ["FOR UPDATE", { rows: [jobRow()], rowCount: 1 }],
    ["FROM memos s", { rows: [{ version: "5", title: null, body: "本文" }], rowCount: 1 }],
    ["RETURNING state,action", { rows: [{ state: "pending", action: "index", kind: "memo", attempts: 2, queued_ms: 1600 }], rowCount: 1 }],
  ]);
  logs = await capture(() => processContextTicket(retry, failing, work));
  assert.equal(logs.info.length, 1);
  assert.equal(logs.info[0].outcome, "retry");
  assert.equal(logs.info[0].reason, "embedding_error");
  assert.equal(logs.info[0].attempt, 2);
  assert.equal(logs.error.length, 0);
  assert.ok(!JSON.stringify(logs.info).includes("private"));

  const last = ticketDb([
    ["SET written=reserved", { rows: [], rowCount: 1 }],
    ["FOR UPDATE", { rows: [jobRow({ attempts: 5 })], rowCount: 1 }],
    ["FROM memos s", { rows: [{ version: "5", title: null, body: "本文" }], rowCount: 1 }],
    ["RETURNING state,action", { rows: [{ state: "failed", action: "index", kind: "memo", attempts: 5, queued_ms: 9000 }], rowCount: 1 }],
  ]);
  logs = await capture(() => processContextTicket(last, { ...env, VECTORIZE: { ...env.VECTORIZE,
    upsert: async () => { throw Error("private"); } } }, work));
  assert.equal(logs.info[0].outcome, "failed");
  assert.equal(logs.info[0].reason, "vectorize_error");
  assert.equal(logs.info[0].attempt, 5);
  assert.deepEqual(logs.error, [[{ event: "context_index.failed" }]]);

  const stale = ticketDb([["FOR UPDATE", { rows: [], rowCount: 0 }]]);
  logs = await capture(() => processContextTicket(stale, env, work));
  assert.equal(logs.info[0].outcome, "skipped");
  assert.equal(logs.info[0].reason, "stale_lease");
});

test("queue send failures and expired leases are logged with a reason", async () => {
  const db = ticketDb([
    ["RETURNING action,kind,attempts", { rows: [{ action: "index", kind: "memo", attempts: 5, queued_ms: 600000 }], rowCount: 1 }],
    ["RETURNING j.revision,j.lease", { rows: [work], rowCount: 1 }],
    ["RETURNING state,action", { rows: [{ state: "pending", action: "index", kind: "document", attempts: 1, queued_ms: 10 }], rowCount: 1 }],
  ]);
  const env = { ...bindings(), CONTEXT_QUEUE: { send: async () => { throw Error("private queue"); } } };
  const logs = await capture(() => dispatchContext(db, env));
  const expired = logs.info.find(l => l.reason === "lease_expired");
  assert.equal(expired.outcome, "failed");
  assert.equal(expired.attempt, 5);
  const send = logs.info.find(l => l.reason === "queue_send_error");
  assert.equal(send.outcome, "retry");
  assert.deepEqual(logs.error, [[{ event: "context_index.failed" }]]);
  assert.ok(!JSON.stringify(logs.info).includes("private"));
});

test("first search: retry Vectorize once with the same embedding, retaining the keyword fallback", async () => {
  const env = bindings();
  let embeds=0, probes=0;
  const query = env.VECTORIZE.query;
  env.AI.run = async () => { embeds++; return {data:[vector]} };
  env.VECTORIZE.query = async (...args) => ++probes===1 ? never() : query(...args);
  const {pack,logs}=await packWith(env);
  assert.equal(probes,2);
  assert.equal(embeds,1);
  assert.equal(logs.length,1);
  const line=JSON.parse(logs[0][0]);
  assert.equal(line.semantic_status,"ok");
  assert.equal(line.initial_status,"vectorize_timeout");
  assert.equal(line.retry_status,"ok");
  assert.ok(line.initial_vectorize_ms>=950);
  assert.ok(!logs[0][0].includes(secretQuery));
  assert.ok(pack.items.some(item=>item.reason==="文字の一致"));
  assert.equal(pack.retry_after_seconds,undefined);
});

test("first search: a lost grant before the second probe stops the retry and delivery", async () => {
  const db=fakeDb(), env=bindings();
  let probes=0, reads=0;
  const query=db.query;
  db.query=async (sql,args)=>{
    if(sql.includes("AS match_rank")&&++reads===1){
      const first=await query(sql,args);
      first.rows[0].refresh_suggested=true;
      return first;
    }
    return reads ? {rows:[]} : query(sql,args);
  };
  env.VECTORIZE.query=async()=>{probes++;return {matches:[]}};
  await assert.rejects(queryBotContextPack(db,actor,contextPackSchema.parse({scope:{task_id:"7"}}),false,env));
  assert.equal(probes,1);
});

test("context timing: optional source read recovery is not attributed to ranking", async t=>{
  const db=fakeDb(), query=db.query;
  let clock=0;
  t.mock.method(performance,"now",()=>clock);
  db.query=async(sql,args)=>{
    if(sql.includes("j.revision=ANY($11::uuid[])")){
      clock+=20;
      throw Object.assign(Error("cancelled"),{code:"57014"});
    }
    if(sql==="ROLLBACK TO SAVEPOINT context_optional")clock+=80;
    const result=await query(sql,args);
    if(sql.includes("AS match_rank") && !clock){
      Object.assign(result.rows[0],{fresh_versions:[crypto.randomUUID()+":1"],index_pending:true});
    }
    return result;
  };
  const timing=new ContextPackTiming();
  timing.enabled=true;
  const {info}=await capture(async()=>{
    await queryBotContextPack(db,actor,contextPackSchema.parse({scope:{task_id:"7"},query:secretQuery}),
      false,bindings(),undefined,timing);
    timing.finish(new Response());
  });
  assert.equal(info[0].fresh_status,"source_timeout");
  assert.equal(info[1].fresh_read_ms,20);
  assert.equal(info[1].recover_ms,80);
  assert.equal(info[1].rank_ms,0);
});

test("a pipelined optional count failure drains both replies before rolling back to the savepoint", async () => {
  const db=fakeDb({countsFail:true});
  db.pipeline=true;
  const query=db.query;
  let saved=false, startedTogether=false;
  db.query=async(sql,params)=>{
    if(sql==="SAVEPOINT context_optional"){
      await new Promise(resolve=>setImmediate(resolve));
      saved=true;
    }
    if(sql.includes("AS unindexed"))startedTogether=!saved;
    return query(sql,params);
  };
  const {info}=await capture(async()=>{
    const pack=await queryBotContextPack(db,actor,contextPackSchema.parse({scope:{task_id:"7"},query:secretQuery}),false,bindings());
    assert.ok(pack.items.some(item=>item.kind==="memo"));
  });
  assert.ok(startedTogether);
  assert.ok(db.calls.indexOf("SAVEPOINT context_optional")>=0);
  assert.ok(db.calls.indexOf("ROLLBACK TO SAVEPOINT context_optional")>db.calls.indexOf("SAVEPOINT context_optional"));
  assert.equal(info[0].index_not_ready,null);
});
