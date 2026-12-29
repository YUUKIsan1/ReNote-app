import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { authzDbUrl, authzInitOnce, makeAuthzDb, seedUser, seedProject, seedTask, seedDocument } from "./helpers/authz-db.mjs";
import { createBrowserBotRequest, listBrowserBotRequests, BotRequestError, queryBotRequests, readBrowserOvernightQueue,
  overnightBotRequestReadSchema, OVERNIGHT_INSTRUCTION, overnightStorageReady, createMcpBotRequest, bindAssigneeRoute, cancelBrowserBotRequest } from "../src/bot-requests.ts";
import { requestFingerprint } from "../src/idempotency.ts";
import { useBotConnection } from "../src/bot-connections.ts";
import { runBotWrite } from "../src/bot-writes.ts";
import { notifySavedBotRequest } from "../src/bot-request-wake.ts";
import { countOvernightRequests } from "../src/bot-overnight-wake.ts";

// overnight queue on real roles and RLS. Runs as its own run-authz group because it applies
// add-bot-request-overnight-production.sql to the shared database.
const file = n => readFileSync(new URL(`../sql/${n}`, import.meta.url), "utf8");
const roles = ["renote_workers_writer","renote_prod_workers_writer","workers_reader","renote_prod_workers_reader","anon","authenticated","service_role"];
const writers = "renote_workers_writer,renote_prod_workers_writer";
const setup = `DO $$ DECLARE r text; BEGIN FOREACH r IN ARRAY ARRAY[${roles.map(r => `'${r}'`).join(",")}] LOOP
 IF to_regrole(r) IS NULL THEN EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOBYPASSRLS',r); END IF; END LOOP; END $$;
 GRANT USAGE ON SCHEMA public TO ${roles.join(",")};
 GRANT SELECT ON users,withdrawn_users,withdrawal_storage_cleanups,projects,tasks,documents,project_status_options,task_status_events TO ${writers};
 GRANT UPDATE(name) ON projects TO ${writers};
 GRANT UPDATE(title) ON tasks,documents TO ${writers};
 GRANT INSERT(user_id,project_id,title,excerpt,source_task_id,document_type,document_kind,post_format,publication_status,generated_at,created_at,updated_at) ON documents TO ${writers};
 GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO ${writers};`;
const chain = ["create-bot-connections-production.sql","create-bot-writes-production.sql","create-bot-requests-production.sql",
  "create-bot-request-wakeups-production.sql","prune-bot-requests-production.sql","add-bot-assignee-routes-production.sql",
  "add-muse-mcp-production.sql","add-bot-request-conversations-production.sql","add-bot-request-overnight-production.sql"];
const is = code => e => e instanceof BotRequestError && e.code === code;
const SCOPES = ["tasks:read","resume:read","documents:draft:create","tasks:status:update","bot_requests:read"];
const ON = { conversations: true, overnight: true };

async function fixture(t, role = "renote_prod_workers_writer") {
  const { client } = await makeAuthzDb();
  await authzInitOnce(client, "public._bot_overnight_fixture", setup + chain.map(file).join("\n"));
  const user = async name => {
    const id = await seedUser(client, name);
    return { id, subject: (await client.query("SELECT supabase_id::text FROM users WHERE id=$1", [id])).rows[0].supabase_id };
  };
  const owner = await user("overnight_owner");
  const projectId = await seedProject(client, owner.id, "P");
  const tasks = [];
  for (let i = 0; i < 12; i++) tasks.push(await seedTask(client, owner.id, { projectId }));
  const documentId = await seedDocument(client, owner.id, { projectId });
  const connect = async (who, scopes = SCOPES) => {
    const id = crypto.randomUUID();
    await client.query(`INSERT INTO bot_connections(id,user_id,supabase_subject,client_id,provider_grant_id,scopes,expires_at)
      VALUES($1,$2,$3,'fixture',$4,$5::text[],clock_timestamp()+interval '1 hour')`, [id, who.id, who.subject, crypto.randomUUID(), scopes]);
    return id;
  };
  const connectionId = await connect(owner);
  const admin = async (sql, args = []) => { await client.query("RESET ROLE"); try { return await client.query(sql, args); } finally { await client.query(`SET ROLE ${role}`); } };
  const version = async (kind, id) => (await admin(`SELECT xmin::text||':'||to_char(updated_at,'YYYY-MM-DD"T"HH24:MI:SS.US')||'Z' AS version FROM ${kind === "task" ? "tasks" : "documents"} WHERE id=$1`, [id])).rows[0].version;
  await client.query(`SET ROLE ${role}`);
  const session = { kind: "browser", subject: owner.subject, role: "authenticated", claims: {} };
  const input = async (patch = {}) => {
    const kind = patch.source_kind ?? "task", id = patch.source_id ?? tasks[0];
    return { client_operation_id: crypto.randomUUID(), connection_id: connectionId, source_kind: kind, source_id: id,
      expected_source_version: await version(kind, id), operation: "create_document_draft", request_mode: "overnight", include_source_text: true, ...patch };
  };
  const create = (body, options = ON, who = session) => createBrowserBotRequest(client, who, body, options);
  const token = (scopes = SCOPES, connection = connectionId) => admin("SELECT client_id, provider_grant_id FROM bot_connections WHERE id=$1", [connection])
    .then(({ rows: [row] }) => ({ subject: owner.subject, connectionId: connection, clientId: row.client_id, providerGrantId: row.provider_grant_id,
      issuer: "https://issuer.example", resource: "https://worker.example/mcp", scopes, consentVersion: 1, expiresAt: Math.floor(Date.now() / 1000) + 3600 }));
  t.after(async () => { await client.query("ROLLBACK"); await client.query("RESET ROLE"); client.release(); });
  return { client, owner, user: async name => { await client.query("RESET ROLE"); try { return await user(name); } finally { await client.query(`SET ROLE ${role}`); } },
    connect: async (who, scopes) => { await client.query("RESET ROLE"); try { return await connect(who, scopes); } finally { await client.query(`SET ROLE ${role}`); } },
    tasks, documentId, projectId, connectionId, session, admin, version, input, create, token };
}

for (const role of ["renote_workers_writer", "renote_prod_workers_writer"]) test(`${role}: overnight saves a fixed template, server due time and a 10-per-connection queue`, { skip: !authzDbUrl() }, async t => {
  const f = await fixture(t, role);
  const first = await f.input({ overnight_note: "  明るめの口調で  " });
  const before = Date.now();
  const saved = await f.create(first);
  assert.equal(saved.state, "pending");
  assert.equal(saved.request_mode, "overnight");
  const due = new Date(saved.due_at);
  assert.equal(due.getUTCHours(), 22); assert.equal(due.getUTCMinutes(), 0);
  assert.ok(due.getTime() - before >= 4 * 3600_000 - 5000 && due.getTime() - before <= 28 * 3600_000 + 5000);
  const row = (await f.admin("SELECT instruction, fingerprint, source_snapshot IS NOT NULL AS attached FROM bot_requests WHERE id=$1", [saved.id])).rows[0];
  assert.equal(row.instruction, `${OVERNIGHT_INSTRUCTION}\n\n本人の一言：\n明るめの口調で`);
  assert.equal(row.attached, true);
  // Snapshot of the saved v1 instruction, independent of the current template and note separator.
  const legacyInstruction = [
    "【朝までの制作パック】この対象（添付の本文）をもとに、次をDocument下書き1件にまとめてください。",
    "1. ネタ案を3つ（各1行＋狙い）",
    "2. いちばん良い案の台本（冒頭3秒のフック／本編／締め）",
    "3. キャプション案を2つ、ハッシュタグ10個以内",
    "4. 撮影リスト（カット・画角・小物・秒数の表）。ショットリストのシートがあれば行も追加",
    "最初に get_style_note が使えるなら読み、口調とNGを守ってください。学びは許可済みの append_document_section でスタイルノートに「Botの学び（提案）」として追記し、上書きしないでください。使えないtoolは飛ばし、公開・承認はしないでください。",
    "",
    "本人の一言：",
    "明るめの口調で",
  ].join("\n");
  const legacyFingerprint = requestFingerprint({
    ...first, overnight_note: "明るめの口調で", instruction: legacyInstruction,
  });
  assert.equal(row.fingerprint, legacyFingerprint);
  // Same operation id and content replays; changed content conflicts.
  const replay = await f.create({ ...first });
  assert.equal(replay.id, saved.id); assert.equal(replay.replayed, true);
  // Replay against a row as it was saved before the template change.
  await f.admin("UPDATE bot_requests SET instruction=$1, fingerprint=$2 WHERE id=$3", [legacyInstruction, legacyFingerprint, saved.id]);
  const legacyReplay = await f.create({ ...first });
  assert.equal(legacyReplay.id, saved.id);
  assert.equal(legacyReplay.replayed, true);
  assert.equal((await f.admin("SELECT instruction FROM bot_requests WHERE id=$1", [saved.id])).rows[0].instruction, legacyInstruction);
  await assert.rejects(f.create({ ...first, overnight_note: "別の一言" }), is("request_id_conflict"));
  // Overnight rows do not take the one standard slot; standard keeps its one-per-connection rule.
  const standard = await f.create({ ...(await f.input({ source_id: f.tasks[1] })), request_mode: undefined, instruction: "通常の依頼" }, ON);
  assert.equal(standard.request_mode, "standard");
  await assert.rejects(f.create({ ...(await f.input({ source_id: f.tasks[2] })), request_mode: "deadline", due_at: new Date(Date.now() + 86400000).toISOString(), instruction: "期限つき" }, ON), is("pending_request_exists"));
  for (let i = 1; i < 10; i++) await f.create(await f.input({ source_id: f.tasks[i] }));
  assert.equal((await f.admin("SELECT count(*)::int AS n FROM bot_requests WHERE connection_id=$1 AND state='pending' AND request_mode='overnight'", [f.connectionId])).rows[0].n, 10);
  await assert.rejects(f.create(await f.input({ source_id: f.tasks[10] })), is("overnight_queue_full"));
  const queue = await readBrowserOvernightQueue(f.client, f.session);
  assert.deepEqual(queue, { ready: true, limit: 10, queues: [{ connection_id: f.connectionId, pending: 10 }] });
  // The DB trigger enforces the cap without the Worker's count.
  await f.client.query("BEGIN");
  await f.client.query("SELECT set_config('renote.bot_request_actor','browser',true),set_config('renote.bot_subject',$1,true)", [f.owner.subject]);
  await assert.rejects(f.client.query(`INSERT INTO bot_requests(id,user_id,supabase_subject,connection_id,client_operation_id,fingerprint,source_kind,source_task_id,project_id,source_version,operation,instruction,write_request_id,request_mode,due_at)
    VALUES(gen_random_uuid(),$1,$2,$3,gen_random_uuid(),'x','task',$4,$5,'v','create_document_draft','i',gen_random_uuid(),'overnight',clock_timestamp()+interval '5 hours')`,
    [f.owner.id, f.owner.subject, f.connectionId, f.tasks[11], f.projectId]), e => e.code === "23514" && e.constraint === "bot_requests_overnight_queue_limit");
  await f.client.query("ROLLBACK");
  // A cancelled overnight request frees one place.
  const list = (await listBrowserBotRequests(f.client, f.session, undefined, true)).requests;
  const victim = list.find(r => r.request_mode === "overnight" && r.state === "pending");
  await f.admin("UPDATE bot_requests SET state='cancelled',cancelled_at=clock_timestamp() WHERE id=$1", [victim.id]);
  assert.equal((await f.create(await f.input({ source_id: f.tasks[10] }))).request_mode, "overnight");
});

test("overnight is refused when switched off, when SQL is missing, and for foreign targets or connections", { skip: !authzDbUrl() }, async t => {
  const f = await fixture(t);
  const count = async () => (await f.admin("SELECT count(*)::int AS n FROM bot_requests WHERE user_id=$1", [f.owner.id])).rows[0].n;
  await assert.rejects(f.create(await f.input(), { conversations: true }), is("overnight_unavailable"));
  await assert.rejects(f.create(await f.input(), { overnight: true }), is("overnight_unavailable"));
  await assert.rejects(f.create(await f.input(), {}), is("overnight_unavailable"));
  // A client-chosen due time, instruction or other operation is not accepted.
  await assert.rejects(f.create({ ...(await f.input()), due_at: new Date(Date.now() + 86400000).toISOString() }), e => e.name === "ZodError");
  await assert.rejects(f.create({ ...(await f.input()), instruction: "上書き" }), e => e.name === "ZodError");
  await assert.rejects(f.create({ ...(await f.input()), operation: "set_task_status", target_status: "in_progress" }), e => e.name === "ZodError");
  await assert.rejects(f.create(await f.input({ overnight_note: "あ".repeat(501) })), e => e.name === "ZodError");
  assert.equal((await f.create(await f.input({ overnight_note: "あ".repeat(500) }))).request_mode, "overnight");
  // SQL not applied: refuse instead of saving a standard request.
  const legacy = { query: (sql, params) => String(sql).includes("position('overnight'") ? Promise.resolve({ rows: [{ ready: false }] }) : f.client.query(sql, params) };
  const before = await count();
  await assert.rejects(createBrowserBotRequest(legacy, f.session, await f.input({ source_id: f.tasks[1] }), ON), is("overnight_not_ready"));
  assert.equal(await count(), before);
  // Foreign Task and another owner's connection.
  const other = await f.user("overnight_other");
  const otherTask = await f.admin("INSERT INTO tasks(user_id,title,status,created_at,updated_at) VALUES($1,'他人','pending',now(),now()) RETURNING id::text", [other.id]).then(r => r.rows[0].id);
  await assert.rejects(f.create({ ...(await f.input({ source_id: f.tasks[1] })), source_id: otherTask }), is("target_unavailable"));
  const otherConnection = await f.connect(other);
  await assert.rejects(f.create(await f.input({ source_id: f.tasks[1], connection_id: otherConnection })), is("target_unavailable"));
  const otherSession = { ...f.session, subject: other.subject };
  await assert.rejects(f.create(await f.input({ source_id: f.tasks[1] }), ON, otherSession), is("target_unavailable"));
  assert.deepEqual((await readBrowserOvernightQueue(f.client, otherSession)).queues, []);
  assert.equal(await count(), before);
  // Overnight stays browser-only in the database as well.
  await f.client.query("BEGIN");
  await f.client.query("SELECT set_config('renote.bot_request_actor','bot',true),set_config('renote.bot_subject',$1,true)", [f.owner.subject]);
  await assert.rejects(f.client.query(`INSERT INTO bot_requests(id,user_id,supabase_subject,connection_id,client_operation_id,fingerprint,source_kind,source_task_id,project_id,source_version,operation,instruction,write_request_id,request_mode,due_at)
    VALUES(gen_random_uuid(),$1,$2,$3,gen_random_uuid(),'x','task',$4,$5,'v','create_document_draft','i',gen_random_uuid(),'overnight',clock_timestamp()+interval '5 hours')`,
    [f.owner.id, f.owner.subject, f.connectionId, f.tasks[2], f.projectId]), e => e.code === "42501");
  await f.client.query("ROLLBACK");
  assert.equal(await overnightStorageReady(f.client), true);
});

test("MCP mode=overnight lists oldest first, completes one by one, and a completed request takes an overnight reply", { skip: !authzDbUrl() }, async t => {
  const f = await fixture(t);
  const a = await f.create(await f.input({ source_id: f.tasks[0] }));
  const b = await f.create(await f.input({ source_kind: "document", source_id: f.documentId, include_source_text: false }));
  const standard = await f.create({ ...(await f.input({ source_id: f.tasks[1] })), request_mode: undefined, instruction: "通常" }, ON);
  const token = await f.token();
  const read = (input, options = { conversations: true, overnight: true }) =>
    useBotConnection(f.client, token, ["bot_requests:read"], (actor, db) => queryBotRequests(db, actor, overnightBotRequestReadSchema.parse(input), null, options));
  const night = await read({ view: "pending", limit: 10, mode: "overnight" });
  assert.deepEqual(night.items.map(i => i.id), [a.id, b.id]);
  assert.ok(night.items.every(i => i.request_mode === "overnight" && i.due_at));
  // Works even with the conversations field switch off: overnight needs the stored mode.
  assert.deepEqual((await read({ view: "pending", limit: 10, mode: "overnight" }, { overnight: true })).items.map(i => i.id), [a.id, b.id]);
  const paged = await read({ view: "pending", limit: 1, mode: "overnight" });
  assert.equal(paged.items[0].id, a.id); assert.equal(paged.has_more, true);
  const second = await useBotConnection(f.client, token, ["bot_requests:read"], (actor, db) =>
    queryBotRequests(db, actor, { view: "pending", limit: 1, mode: "overnight" }, paged.last, { conversations: true, overnight: true }));
  assert.equal(second.items[0].id, b.id);
  const all = await read({ view: "pending", limit: 10 });
  assert.deepEqual(all.items.map(i => i.id), [standard.id, b.id, a.id]);
  assert.deepEqual(all.items.map(i => i.request_mode), ["standard", "overnight", "overnight"]);
  const legacy = await read({ view: "pending", limit: 10 }, {});
  assert.deepEqual(legacy.items.map(i => i.id), [standard.id, b.id, a.id]);
  assert.ok(legacy.items.every(i => !Object.hasOwn(i, "request_mode")));
  await assert.rejects(read({ view: "pending", limit: 10, mode: "overnight" }, { conversations: true }), e => e.message === "Unauthorized");
  // Complete the first one with the existing linked draft write.
  const item = night.items[0];
  await useBotConnection(f.client, token, ["documents:draft:create"], (actor, db) => runBotWrite(db, actor, "create_document_draft",
    { request_id: item.write_request_id, bot_request_id: item.id, project_id: item.project_id, title: "制作パック", body: "ネタ案" },
    crypto.randomUUID(), new AbortController().signal, undefined, { botRequestsEnabled: true }));
  assert.deepEqual((await read({ view: "pending", limit: 10, mode: "overnight" })).items.map(i => i.id), [b.id]);
  assert.equal(await countOvernightRequests(f.client, f.owner.subject, f.connectionId), 1);
  // Redo: an overnight reply to the completed overnight request. A pending parent is refused.
  const reply = await f.create(await f.input({ source_id: f.tasks[0], reply_to_request_id: a.id, overnight_note: "もっと短く" }));
  assert.equal(reply.request_mode, "overnight"); assert.equal(reply.reply_to_request_id, a.id); assert.equal(reply.conversation_id, a.id);
  await assert.rejects(f.create(await f.input({ source_kind: "document", source_id: f.documentId, include_source_text: false, reply_to_request_id: b.id })), is("reply_unavailable"));
  // The owner sees the disconnected overnight queue. A new connection cannot read it.
  await f.admin("UPDATE bot_connections SET revoked_at=clock_timestamp() WHERE id=$1", [f.connectionId]);
  const history = (await listBrowserBotRequests(f.client, f.session, undefined, true)).requests;
  assert.deepEqual(history.filter(r => r.connection_disconnected).map(r => r.id).sort(), [standard.id,b.id,reply.id].sort());
  const otherConnection = await f.connect(f.owner);
  const otherToken = await f.token(SCOPES, otherConnection);
  const foreign = await useBotConnection(f.client, otherToken, ["bot_requests:read"], (actor, db) =>
    queryBotRequests(db, actor, { view: "pending", limit: 10, mode: "overnight" }, null, { conversations: true, overnight: true }));
  assert.deepEqual(foreign.items, []);
});

for (const role of ["renote_workers_writer", "renote_prod_workers_writer"]) test(`${role}: Muse delegation coexists with overnight pending without exposing the receiver's requests`, { skip: !authzDbUrl() }, async t => {
  const f = await fixture(t, role);
  await bindAssigneeRoute(f.client, f.session, { slot: "muse", connection_id: f.connectionId }, { muse: true });
  const night = await f.create(await f.input());
  const scopes = [...SCOPES, "documents:read", "bot_requests:create"];
  const sender = await f.connect(f.owner, scopes);
  const token = await f.token(scopes, sender);
  const input = { client_operation_id: crypto.randomUUID(), source_kind: "task", source_id: f.tasks[1],
    expected_source_version: await f.version("task", f.tasks[1]), operation: "create_document_draft", instruction: "日中の依頼", assignee_slot: "muse" };
  const send = (body = input) => useBotConnection(f.client, token, scopes, (actor, db) => createMcpBotRequest(db, actor, body), { exclusive: true });
  const hidden = await useBotConnection(f.client, token, scopes, (_actor, db) =>
    db.query("SELECT id FROM bot_requests WHERE connection_id=$1 AND state='pending'", [f.connectionId]));
  assert.deepEqual(hidden.rows, []);
  const saved = await send();
  assert.equal(saved.state, "pending");
  assert.equal((await send()).id, saved.id);
  const stored = (await f.admin("SELECT connection_id::text,requester_connection_id::text FROM bot_requests WHERE id=$1", [saved.id])).rows[0];
  assert.deepEqual(stored, { connection_id: f.connectionId, requester_connection_id: sender });
  const receiver = await f.token();
  const received = await useBotConnection(f.client, receiver, SCOPES, (actor, db) =>
    queryBotRequests(db, actor, { view: "pending", limit: 10 }, null, { conversations: true, assignees: true, delegation: true }));
  assert.deepEqual(received.items.map(r => r.id), [saved.id, night.id]);
  assert.deepEqual(received.items.map(r => r.request_mode), ["standard", "overnight"]);
  const second = { ...input, client_operation_id: crypto.randomUUID() };
  await assert.rejects(send(second), is("pending_request_exists"));
  await cancelBrowserBotRequest(f.client, f.session, night.id);
  // Removing the night queue does not remove the existing standard one-slot limit.
  await assert.rejects(send(second), is("pending_request_exists"));
  await cancelBrowserBotRequest(f.client, f.session, saved.id);
  assert.equal((await send(second)).state, "pending");
});

test("conversations OFF keeps overnight pending blocking a normal request until cancellation", { skip: !authzDbUrl() }, async t => {
  const f = await fixture(t);
  const night = await f.create(await f.input());
  const standard = { ...(await f.input({ source_id: f.tasks[1] })), request_mode: undefined, instruction: "通常" };
  delete standard.request_mode;
  await assert.rejects(f.create(standard, {}), is("pending_request_exists"));
  assert.deepEqual((await listBrowserBotRequests(f.client, f.session, undefined, true)).requests.map(r => r.id), [night.id]);
  await cancelBrowserBotRequest(f.client, f.session, night.id);
  assert.equal((await f.create(standard, {})).state, "pending");
});

test("the fixed template names neither Task nor Document for either source", { skip: !authzDbUrl() }, async t => {
  const f = await fixture(t);
  for (const [source_kind, source_id] of [["task", f.tasks[0]], ["document", f.documentId]]) {
    const saved = await f.create(await f.input({ source_kind, source_id }));
    const row = (await f.admin("SELECT instruction FROM bot_requests WHERE id=$1", [saved.id])).rows[0];
    assert.match(row.instruction, /^【朝までの制作パック】この対象（添付の本文）/);
    assert.doesNotMatch(row.instruction, /このTask|このDocument/);
  }
});

test("overnight pilot requests never reserve a wake on save or explicit retry", { skip: !authzDbUrl() }, async t => {
  const f = await fixture(t);
  const env = { BOT_REQUESTS_WEBHOOK_ENABLED: "true", BOT_REQUESTS_WEBHOOK_URL: "https://routine.example/hook",
    BOT_REQUESTS_WEBHOOK_ORIGIN: "https://routine.example", BOT_REQUESTS_WEBHOOK_PATH: "/hook", BOT_REQUESTS_WEBHOOK_KEY: "fixture-only",
    BOT_REQUESTS_PILOT_SUBJECT: f.owner.subject, BOT_REQUESTS_PILOT_CONNECTION_ID: f.connectionId };
  const calls = [];
  const mockFetch = async (_url, init) => { calls.push(init.body); return new Response(null, { status: 200 }); };
  for (const source_id of f.tasks.slice(0, 2)) {
    const saved = await f.create(await f.input({ source_id }));
    assert.equal(await notifySavedBotRequest(f.client, f.session, env, saved.id, "initial", mockFetch, async () => ["8.8.8.8"]), "unconfigured");
    assert.equal(await notifySavedBotRequest(f.client, f.session, env, saved.id, "retry", mockFetch, async () => ["8.8.8.8"]), "unconfigured");
    assert.equal((await f.admin("SELECT state FROM bot_requests WHERE id=$1", [saved.id])).rows[0].state, "pending");
  }
  assert.deepEqual(calls, []);
  assert.equal((await f.admin("SELECT 1 FROM bot_request_wakeups WHERE user_id=$1", [f.owner.id])).rowCount, 0);
});

test("reapplying the conversations SQL keeps overnight rows and the overnight SQL is re-runnable", { skip: !authzDbUrl() }, async t => {
  const f = await fixture(t);
  await f.create(await f.input());
  await f.admin(file("add-bot-request-conversations-production.sql"));
  await f.admin(file("add-bot-request-overnight-production.sql"));
  const verify = (await f.admin(file("verify-bot-request-overnight-production.sql"))).rows[0];
  assert.deepEqual(Object.values(verify), [true, true, true, true, true]);
  const base = (await f.admin(file("verify-bot-requests-production.sql"))).rows[0];
  assert.equal(base.pending_limit_ready, true);
});

for (const role of ["renote_workers_writer", "renote_prod_workers_writer"]) test(`${role}: nightly count uses only active, visible, unexpired overnight work for this connection`, { skip: !authzDbUrl() }, async t => {
  const f = await fixture(t, role);
  const count = () => countOvernightRequests(f.client, f.owner.subject, f.connectionId);
  assert.equal(await count(), 0);
  const first = await f.create(await f.input());
  const second = await f.create(await f.input({ source_id: f.tasks[1] }));
  const other = await f.connect(f.owner);
  await f.create(await f.input({ connection_id: other, source_id: f.tasks[2] }));
  assert.equal(await count(), 2);
  assert.equal(await countOvernightRequests(f.client, (await f.user("outsider")).subject, f.connectionId), 0);
  await cancelBrowserBotRequest(f.client, f.session, first.id);
  assert.equal(await count(), 1);
  await cancelBrowserBotRequest(f.client, f.session, second.id);
  // due_at is immutable. Seed a still-pending request with all three timestamps in the past.
  await f.client.query("BEGIN");
  await f.client.query("SELECT set_config('renote.bot_request_actor','browser',true)");
  await f.admin(`INSERT INTO bot_requests(id,user_id,supabase_subject,connection_id,client_operation_id,fingerprint,
      source_kind,source_task_id,project_id,source_version,operation,instruction,write_request_id,request_mode,created_at,due_at,expires_at)
    SELECT gen_random_uuid(),user_id,supabase_subject,connection_id,gen_random_uuid(),fingerprint,
      source_kind,source_task_id,project_id,source_version,operation,instruction,gen_random_uuid(),request_mode,
      now()-interval '2 days',now()-interval '1 day',now()-interval '1 hour' FROM bot_requests WHERE id=$1`, [second.id]);
  await f.client.query("COMMIT");
  assert.equal(await count(), 0);
  assert.equal(await countOvernightRequests(f.client, f.owner.subject, other), 1);
  await f.admin("UPDATE bot_connections SET revoked_at=clock_timestamp() WHERE id=$1", [other]);
  assert.equal(await countOvernightRequests(f.client, f.owner.subject, other), 0);
});
