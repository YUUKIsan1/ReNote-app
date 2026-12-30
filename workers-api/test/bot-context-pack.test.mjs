import assert from "node:assert/strict";
import test from "node:test";
import { SignJWT } from "jose";
import { handleBotRequests } from "../src/bot-request-http.ts";
import worker from "../src/index.ts";
import { botRequestCreateSchema, mcpBotRequestCreateSchema, overnightBotRequestCreateSchema, queryBotRequests } from "../src/bot-requests.ts";
import { redoInstruction } from "../src/bot-inbox.ts";
import { runBotAppend, runBotWrite } from "../src/bot-writes.ts";
import { availableBotScopes, validBotScopes } from "../src/bot-auth.ts";
import { contextPackSchema, buildContextPack, queryBotContextPack } from "../src/bot-context-pack.ts";

const scope = { task_id: "7" };
const opts = patch => contextPackSchema.parse({ scope, ...patch });
const updated_at = "2026-12-08T12:34:56.000Z";
const row = { kind: "document", id: "15", title: "方針", updated_at, body: "無関係な前段\n\n予算は一万円\n\n無関係な後段" };

test("context:read is advertised only after explicit enablement", () => {
  const env = { MCP_ENABLED: "true", MCP_READ_ENABLED: "true", MCP_DOCUMENT_READ_ENABLED: "true", MCP_CONTEXT_PACK_ENABLED: "true" };
  assert.ok(availableBotScopes(env).includes("context:read"));
  for (const key of Object.keys(env)) assert.ok(!availableBotScopes({ ...env, [key]: "false" }).includes("context:read"));
  assert.ok(validBotScopes(["context:read"]));
  assert.ok(!validBotScopes(["context:read", "context:read"]));
});

test("context excerpts keep provenance and only matching paragraphs", () => {
  const pack = buildContextPack([row], ["予算"], opts());
  assert.deepEqual(pack.items.map(({ kind, id, title, updated_at, excerpt }) => ({ kind, id, title, updated_at, excerpt })),
    [{ kind: "document", id: "15", title: "方針", updated_at, excerpt: "予算は一万円" }]);
  assert.equal(pack.budget.used_chars, 8);
  assert.equal(pack.truncated, false);
  assert.doesNotMatch(JSON.stringify(pack), /無関係/);
});

test("the previous draft, titles and Unicode excerpts all share both limits", () => {
  const draft = { ...row, kind: "draft", previous: true, body: "😀".repeat(10) };
  const result = buildContextPack([draft, { ...row, id: "16" }], [], opts({ max_chars: 6 }));
  assert.equal(result.previous_draft.excerpt, "😀".repeat(4));
  assert.equal(result.budget.used_chars, 6);
  assert.equal(result.items.length, 0);
  assert.equal(result.truncated, true);
  const many = Array.from({ length: 20 }, (_, i) => ({ ...row, id: String(i + 1) }));
  const pack = buildContextPack(many, ["予算"], opts({ limit: 2 }));
  assert.equal(pack.items.length, 2);
  assert.equal(pack.truncated, true);
  for (const patch of [{ limit: 13 }, { max_chars: 6001 }, { max_chars: 0 }, { scope: { task_id: "9223372036854775808" } },
    { scope: { ...scope, document_id: "4" } }, { bot_request_id: crypto.randomUUID(), query: "other" }]) assert.throws(() => opts(patch));
});

test("scope failures never touch data or accept caller-supplied references", async () => {
  const db = { query: () => assert.fail("unexpected query") };
  for (const scopes of [[], ["bot_requests:read"], ["context:read"]]) {
    await assert.rejects(queryBotContextPack(db, { kind: "bot", connectionId: crypto.randomUUID(), scopes }, { bot_request_id: crypto.randomUUID() }, true), /Unauthorized/);
  }
  assert.throws(() => opts({ reference_ids: ["44"] }));
});

test("context API enforces browser authentication, origin and strict input", async () => {
  const origin = "https://app.example";
  const env = { SUPABASE_URL: "https://fixture.supabase.co", SUPABASE_JWT_SECRET: crypto.randomUUID() + crypto.randomUUID(),
    FRONTEND_URLS: origin, BOT_REQUESTS_UI_ENABLED: "true", BOT_OAUTH_ENABLED: "true", BOT_OAUTH_STATE: {}, OAUTH_KV: {},
    MCP_ENABLED: "true", MCP_READ_ENABLED: "true", MCP_DOCUMENT_READ_ENABLED: "true", MCP_CONTEXT_PACK_ENABLED: "true",
    BOT_OAUTH_RATE: { limit: async () => ({ success: true }) } };
  const subject = crypto.randomUUID();
  const token = await new SignJWT({ role: "authenticated" }).setProtectedHeader({ alg: "HS256" }).setSubject(subject)
    .setIssuer(env.SUPABASE_URL + "/auth/v1").setAudience("authenticated").setExpirationTime("5m")
    .sign(new TextEncoder().encode(env.SUPABASE_JWT_SECRET));
  const request = (data = { scope }, headers = {}, search = "") => new Request("https://api.example/api/v1/bot/context-pack" + search, {
    method: "POST", headers: { origin, authorization: "Bearer " + token, "content-type": "application/json", ...headers },
    body: JSON.stringify(data),
  });
  assert.equal((await worker.fetch(request(), { ...env, MCP_CONTEXT_PACK_ENABLED: undefined })).status, 404);
  assert.equal((await worker.fetch(request(undefined, { authorization: "Bearer delegated" }), env)).status, 401);
  const block = async () => assert.fail("unexpected SQL");
  for (const invalid of [request({}, { origin: "https://elsewhere.example" }), request({ scope, user_id: "9" }),
    request({ scope, bot_request_id: crypto.randomUUID() }), request({ scope }, {}, "?q=private")]) {
    assert.equal((await handleBotRequests(invalid, env, fetch, block)).status, 400);
  }
  const statements = [];
  const db = async (_env, run) => run({ query: async (sql, values) => {
    statements.push({ sql, values });
    if (sql.startsWith("SELECT u.id::text FROM users u")) return { rows: [{ id: "42" }] };
    if (sql.includes("AS match_rank")) return { rows: [{ ...row, task_id: "7", project_id: "2" }] };
    return { rows: [{ title: "予算" }] };
  } });
  const response = await handleBotRequests(request({ scope, query: "予算" }), env, fetch, db);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control"), /no-store/);
  assert.equal((await response.json()).items[0].excerpt, "予算は一万円");
  const sql = statements.find(s => s.sql.includes("AS match_rank"));
  assert.deepEqual(sql.values.slice(0, 6), ["42", null, subject, null, "7", null]);
  assert.doesNotMatch(sql.sql, /ciphertext|source_snapshot|source_memo_text\b|予算/);
  assert.match(sql.sql, /CASE WHEN NOT d.protection_enabled THEN d.excerpt END/);
  assert.match(sql.sql, /CASE WHEN NOT m.protection_enabled THEN m.memo_text END/);
  assert.match(sql.sql, /d.user_id=\$1 AND d.closed_at IS NULL/);
  assert.match(sql.sql, /m.user_id=\$1 AND NOT m.protection_enabled/);
  // An unlinked result may be a legacy draft only at its original write version.
  assert.match(sql.sql, /old\.result_version=d\.xmin::text\|\|':'\|\|to_char\(d\.updated_at,/);
  assert.match(sql.sql, /a\.task_id IS NULL OR rel\.linked\) AS previous/);
  assert.match(sql.sql, /rel\.linked OR \(a\.task_id IS NULL AND d\.id=a\.previous_id\)/);
});

test("only browser selections grant references, regardless of whitespace or reused instructions", () => {
  const input = { client_operation_id: crypto.randomUUID(), connection_id: crypto.randomUUID(), source_kind: "task", source_id: "2",
    expected_source_version: "1:2026-12-08T12:34:56.000000Z", operation: "create_document_draft" };
  const line = "参考資料：[予算](/documents/22)";
  for (const suffix of ["", "  ", "\t", "　"]) {
    const request = botRequestCreateSchema.parse({ ...input, instruction: "確認\n" + line + suffix });
    assert.equal(request.reference_document_ids, undefined);
  }
  const selected = { ...input, instruction: "確認", reference_document_ids: ["23"] };
  assert.deepEqual(botRequestCreateSchema.parse(selected).reference_document_ids, ["23"]);
  assert.deepEqual(overnightBotRequestCreateSchema.parse({ ...input, request_mode: "overnight", overnight_note: line,
    reference_document_ids: ["23"] }).reference_document_ids, ["23"]);
  for (const ids of [["23","23"], ["0"], ["9223372036854775808"], Array.from({length:13},(_,i)=>String(i+1))])
    assert.throws(() => botRequestCreateSchema.parse({ ...selected, reference_document_ids: ids }));
  const { connection_id, ...external } = selected;
  assert.throws(() => mcpBotRequestCreateSchema.parse({ ...external, assignee_slot: "muse" }));
});

test("request delivery strips stale reference lines and uses only the current, visible selection", async () => {
  const session = { kind:"bot", userId:"12", connectionId:crypto.randomUUID(), scopes:["bot_requests:read"] };
  const read = async (references, instruction) => {
    const client = { query: async sql => ({rows:sql.includes("pg_attribute") ? [{ references_ready:true }] : [{ instruction, live_references:references }]}) };
    return (await queryBotRequests(client, session, {view:"pending", limit:10}, null)).items[0]?.instruction;
  };
  const old = "予算を確認\n\n参考資料：[非公開](/documents/12) 　 \r\n参考資料：[以前の名前](/documents/13)";
  assert.equal(await read([],old), "予算を確認");
  assert.equal(await read([{id:"13",title:"更新後"}],old), "予算を確認\n\n参考資料：[更新後](/documents/13)");
  assert.equal(await read([], "確認\n参考資料：[非公開](/docu"), undefined);
  assert.equal(await read([], "確認\n通常の文章"), "確認\n通常の文章");
  const restricted = "要約して\n参考資料：[前稿]のみ参照可。他の資料は使わない";
  assert.equal(await read([], restricted + "\n参考資料：[旧稿](/documents/45)"), restricted);
  assert.equal(await read([], restricted + "\n参考資料：[非公開"), undefined);
});

test("draft task ID comes only from the validated request, never an unlinked or document request", async () => {
  const session = { kind: "bot", userId: "42", connectionId: crypto.randomUUID(),
    scopes: ["bot_requests:read", "documents:draft:create"] };
  for (const source of ["task", "document", null]) {
    let inserted;
    const request_id = crypto.randomUUID();
    const db = { query: async (sql, args) => {
      if (sql.includes("FROM bot_requests WHERE")) return { rows: [{
        source_kind: source, source_task_id: source === "task" ? "71" : null, source_document_id: source === "document" ? "69" : null,
        state: "pending", actionable: true, write_request_id: request_id, operation: "create_document_draft",
      }] };
      if (sql.includes("FROM bot_write_receipts")) return { rows: [] };
      if (sql.includes("INSERT INTO documents")) {
        assert.match(sql, /source_task_id/);
        inserted = args[4];
        return { rows: [{id:"99", status:"draft", version:"1:stamp"}] };
      }
      return { rows: [{ id:"1" }] };
    } };
    await runBotWrite(db, session, "create_document_draft", { title:"記事", body:"本文", request_id,
      ...(source ? {bot_request_id:crypto.randomUUID()} : {}) }, crypto.randomUUID(), new AbortController().signal,
      undefined, {botRequestsEnabled:true});
    assert.equal(inserted, source === "task" ? "71" : null);
  }
});

const held = "要約して\n参考資料：[旧資料名](/documents/99)だけ使用";
const actor = { kind:"bot", userId:"12", connectionId:crypto.randomUUID(),
  scopes:["bot_requests:read","context:read","documents:draft:create","documents:append"] };

test("ambiguous stored instructions are withheld together with the snapshot, without losing the next request", async () => {
  const rows = [held,"次の依頼","最後の依頼"].map((instruction, n) => ({
    id: crypto.randomUUID(), cursor_at:String(n), instruction, source_snapshot: n === 0 ? "旧資料の内容" : null,
  }));
  const db = { async query(sql, params) {
    if (sql.includes("AS lineage")) return { rows: [{lineage:false}] };
    if (sql.includes("pg_attribute")) return {rows:[{}]};
    const start = rows.findIndex(r=>r.id===params[4])+1;
    return {rows:rows.slice(start, start + params[5])};
  } };
  const first = await queryBotRequests(db,actor,{view:"pending",limit:2},null);
  assert.deepEqual(first.items.map(i=>i.instruction),["次の依頼"]);
  assert.doesNotMatch(JSON.stringify(first),/旧資料|要約して|documents\/99/);
  assert.equal(first.has_more,true);
  assert.equal(first.last.id,rows[1].id);
  const next = await queryBotRequests(db,actor,{view:"pending",limit:2},first.last);
  assert.deepEqual(next.items.map(i=>i.instruction),["最後の依頼"]);
  assert.equal(next.has_more,false);
});

test("held requests cannot fetch a context pack, including with a known request ID", async () => {
  let searches = 0;
  const db = { async query(sql) {
    if (sql.includes("AS match_rank")) searches++;
    return {rows:[{title:"予算",instruction:held}]};
  } };
  await assert.rejects(queryBotContextPack(db,actor,contextPackSchema.parse({bot_request_id:crypto.randomUUID()}),false),{code:"target_unavailable"});
  assert.equal(searches,0);
});

test("redo refuses an unclear parent or a correction that would truncate the original restrictions", () => {
  assert.throws(()=>redoInstruction("短く",held),{code:"reference_ambiguous"});
  assert.equal(redoInstruction("短く","要約して\n参考資料：[旧資料名](/documents/99)"),"やり直し：短く\n\n要約して");
  const parent = "a".repeat(4060) + "他の資料は使わない";
  assert.throws(()=>redoInstruction("短く",parent),{code:"snapshot_too_large"});
});

for (const append of [false,true]) test("held requests block known linked " + (append ? "append" : "write") + " IDs", async () => {
  const request_id = crypto.randomUUID();
  const db = { async query(sql) {
    if (sql.includes("FROM bot_requests")) return {rows:[{state:"pending", actionable:true, instruction:held,
      write_request_id:request_id, operation:"create_document_draft", source_kind:"task", source_task_id:"7"}]};
    if (sql.includes("SELECT d.content_format")) return {rows:[{content_format:"page", publication_status:"draft"}]};
    if (sql.includes("FROM bot_write_receipts")) return {rows:[]};
    assert.doesNotMatch(sql,/INSERT INTO documents|UPDATE documents/);
    return {rows:[{id:"7"}]};
  }};
  const ids = {request_id, bot_request_id:crypto.randomUUID(), body:"内容"};
  const args = [crypto.randomUUID(),new AbortController().signal,undefined,{botRequestsEnabled:true}];
  const write = append
    ? runBotAppend(db, actor, "append_document_section", {...ids,document_id:"2",heading:"追記",expected_version:"1:2026-12-08T12:34:56.000000Z"}, ...args)
    : runBotWrite(db, actor, "create_document_draft", {...ids,title:"案"}, ...args);
  await assert.rejects(write,{code:"request_unavailable"});
});
