import { requestContextSql } from "./helpers/authz-context-schema.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { authzDbUrl, authzInitOnce, makeAuthzDb, seedUser, seedProject, seedTask, seedDocument } from "./helpers/authz-db.mjs";
import { createBrowserBotRequest, queryBotRequests, overnightBotRequestReadSchema } from "../src/bot-requests.ts";
import { readBrowserBotInbox, reviewBrowserBotRequest, BotReviewError, BotInboxUnavailableError } from "../src/bot-inbox.ts";
import { useBotConnection } from "../src/bot-connections.ts";
import { SignJWT } from "jose";
import { handleBotRequests } from "../src/bot-request-http.ts";
import { queryDocumentShow } from "../src/documents.ts";
import { runBotWrite } from "../src/bot-writes.ts";

// owner review on real roles and RLS. Own run-authz group: applies the review SQL to the shared DB.
const file = n => readFileSync(new URL(`../sql/${n}`, import.meta.url), "utf8");
const roles = ["renote_workers_writer","renote_prod_workers_writer","workers_reader","renote_prod_workers_reader","anon","authenticated","service_role"];
const writers = "renote_workers_writer,renote_prod_workers_writer";
const setup = `DO $$ DECLARE r text; BEGIN FOREACH r IN ARRAY ARRAY[${roles.map(r => `'${r}'`).join(",")}] LOOP
 IF to_regrole(r) IS NULL THEN EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOBYPASSRLS',r); END IF; END LOOP; END $$;
 GRANT USAGE ON SCHEMA public TO ${roles.join(",")};
 GRANT SELECT ON users,withdrawn_users,withdrawal_storage_cleanups,projects,tasks,documents,project_status_options,task_status_events TO ${writers};
 GRANT UPDATE(name) ON projects TO ${writers};
 GRANT UPDATE(title,status,approved_at,project_status_option_id,updated_at) ON tasks TO ${writers};
 GRANT UPDATE(title) ON documents TO ${writers};
  GRANT INSERT ON product_events TO ${writers};
 GRANT INSERT(task_id,event_type,from_status,to_status,created_at,updated_at) ON task_status_events TO ${writers};
 GRANT INSERT(user_id,project_id,title,excerpt,source_task_id,document_type,document_kind,post_format,publication_status,generated_at,created_at,updated_at) ON documents TO ${writers};
 GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO ${writers};`;
const chain = ["create-bot-connections-production.sql","create-bot-writes-production.sql","create-bot-requests-production.sql",
  "create-bot-request-wakeups-production.sql","prune-bot-requests-production.sql","add-bot-assignee-routes-production.sql",
  "add-muse-mcp-production.sql","add-bot-request-conversations-production.sql","add-bot-request-overnight-production.sql",
  "add-bot-request-reviews-production.sql"];
const isReview = code => e => e instanceof BotReviewError && e.code === code;
const SCOPES = ["tasks:read","resume:read","documents:draft:create","tasks:status:update","bot_requests:read"];
const ON = { conversations: true, overnight: true };
const REVIEW_ON = { overnight: true, canNotify: () => false };

async function fixture(t, role = "renote_prod_workers_writer") {
  const { client } = await makeAuthzDb();
  t.after(async () => { await client.query("ROLLBACK"); await client.query("RESET ROLE"); client.release(); });
  await authzInitOnce(client, "public._bot_review_fixture", setup + chain.map(file).join("\n") + requestContextSql(file));
  const user = async name => {
    const id = await seedUser(client, name);
    return { id, subject: (await client.query("SELECT supabase_id::text FROM users WHERE id=$1", [id])).rows[0].supabase_id };
  };
  const owner = await user("review_owner");
  const projectId = await seedProject(client, owner.id, "P");
  const tasks = [];
  for (let i = 0; i < 4; i++) tasks.push(await seedTask(client, owner.id, { projectId }));
  const documentId = await seedDocument(client, owner.id, { projectId });
  const connectionId = crypto.randomUUID();
  await client.query(`INSERT INTO bot_connections(id,user_id,supabase_subject,client_id,provider_grant_id,scopes,expires_at,client_name)
    VALUES($1,$2,$3,'fixture',$4,$5::text[],clock_timestamp()+interval '1 hour','夜のBot')`, [connectionId, owner.id, owner.subject, crypto.randomUUID(), SCOPES]);
  const admin = async (sql, args = []) => { await client.query("RESET ROLE"); try { return await client.query(sql, args); } finally { await client.query(`SET ROLE ${role}`); } };
  const version = async (kind, id) => (await admin(`SELECT xmin::text||':'||to_char(updated_at,'YYYY-MM-DD"T"HH24:MI:SS.US')||'Z' AS version FROM ${kind === "task" ? "tasks" : "documents"} WHERE id=$1`, [id])).rows[0].version;
  await client.query(`SET ROLE ${role}`);
  const session = { kind: "browser", subject: owner.subject, role: "authenticated", claims: {} };
  const token = async () => {
    const row = (await admin("SELECT client_id, provider_grant_id FROM bot_connections WHERE id=$1", [connectionId])).rows[0];
    return { subject: owner.subject, connectionId, clientId: row.client_id, providerGrantId: row.provider_grant_id,
      issuer: "https://issuer.example", resource: "https://worker.example/mcp", scopes: SCOPES, consentVersion: 1, expiresAt: Math.floor(Date.now() / 1000) + 3600 };
  };
  /** Save an overnight draft request and complete it with the linked Bot write. */
  const complete = async (kind = "task", id = tasks[0], title = "朝の下書き") => {
    const saved = await createBrowserBotRequest(client, session, { client_operation_id: crypto.randomUUID(), connection_id: connectionId, source_kind: kind, source_id: id,
      expected_source_version: await version(kind, id), operation: "create_document_draft", request_mode: "overnight", include_source_text: kind === "task" }, ON);
    const tk = await token();
    const page = await useBotConnection(client, tk, ["bot_requests:read"], (actor, db) =>
      queryBotRequests(db, actor, overnightBotRequestReadSchema.parse({ view: "pending", limit: 10, mode: "overnight" }), null, ON));
    const item = page.items.find(i => i.id === saved.id);
    await useBotConnection(client, tk, ["documents:draft:create"], (actor, db) => runBotWrite(db, actor, "create_document_draft",
      { request_id: item.write_request_id, bot_request_id: item.id, project_id: item.project_id, title, body: "本文" },
      crypto.randomUUID(), new AbortController().signal, undefined, { botRequestsEnabled: true }));
    return saved.id;
  };
  return { client, owner, user: async name => { await client.query("RESET ROLE"); try { return await user(name); } finally { await client.query(`SET ROLE ${role}`); } },
    tasks, documentId, projectId, connectionId, session, admin, version, complete, token };
}

for (const role of ["renote_workers_writer", "renote_prod_workers_writer"]) test(`${role}: inbox lists completed unreviewed drafts and OK approves the Task once`, { skip: !authzDbUrl() }, async t => {
  const f = await fixture(t, role);
  const first = await f.complete("task", f.tasks[0], "一つめ");
  const second = await f.complete("document", f.documentId, "二つめ");
  const inbox = await readBrowserBotInbox(f.client, f.session);
  assert.equal(inbox.count, 2);
  assert.deepEqual(inbox.items.map(i => i.id), [second, first]);
  const card = inbox.items[1];
  assert.equal(card.result_title, "一つめ"); assert.equal(card.bot_name, "夜のBot"); assert.equal(card.source_kind, "task");
  assert.equal(card.task_status, "in_progress"); assert.equal(card.task_version, await f.version("task", f.tasks[0]));
  // Another owner sees nothing and cannot review.
  const other = await f.user("review_other");
  const otherSession = { ...f.session, subject: other.subject };
  assert.deepEqual(await readBrowserBotInbox(f.client, otherSession), { items: [], count: 0, next_cursor: null });
  await assert.rejects(reviewBrowserBotRequest(f.client, otherSession, first, { decision: "accepted", client_operation_id: crypto.randomUUID() }, REVIEW_ON), isReview("review_not_found"));
  // A Bot session is refused.
  await assert.rejects(readBrowserBotInbox(f.client, { kind: "bot", subject: f.owner.subject }), e => e.message === "Unauthorized");
  // OK at the shown version approves the pending Task inside the same transaction.
  const op = crypto.randomUUID();
  const ok = await reviewBrowserBotRequest(f.client, f.session, first, { decision: "accepted", client_operation_id: op, expected_task_version: card.task_version }, REVIEW_ON);
  assert.equal(ok.task_update, "approved"); assert.equal(ok.replayed, false);
  const task = (await f.admin("SELECT status, approved_at IS NOT NULL AS approved FROM tasks WHERE id=$1", [f.tasks[0]])).rows[0];
  assert.deepEqual(task, { status: "approved", approved: true });
  assert.equal((await f.admin("SELECT count(*)::int AS n FROM task_status_events WHERE task_id=$1 AND to_status='approved'", [f.tasks[0]])).rows[0].n, 1);
  // Same operation replays; another operation is a conflict.
  const replay = await reviewBrowserBotRequest(f.client, f.session, first, { decision: "accepted", client_operation_id: op, expected_task_version: card.task_version }, REVIEW_ON);
  assert.equal(replay.replayed, true);
  await assert.rejects(reviewBrowserBotRequest(f.client, f.session, first, { decision: "accepted", client_operation_id: crypto.randomUUID() }, REVIEW_ON), isReview("review_exists"));
  await assert.rejects(reviewBrowserBotRequest(f.client, f.session, first, { decision: "redo", note: "やり直し", client_operation_id: op }, REVIEW_ON), isReview("review_exists"));
  assert.deepEqual((await readBrowserBotInbox(f.client, f.session)).items.map(i => i.id), [second]);
  // Older than 7 days drops out of the inbox and cannot be reviewed.
  await f.admin("ALTER TABLE bot_requests DISABLE TRIGGER USER");
  try {
    await f.admin(`UPDATE bot_requests SET completed_at=completed_at-interval '8 days',created_at=created_at-interval '8 days',
      expires_at=expires_at-interval '8 days',due_at=due_at-interval '8 days' WHERE id=$1`, [second]);
  } finally { await f.admin("ALTER TABLE bot_requests ENABLE TRIGGER USER"); }
  const aged = (await f.admin("SELECT completed_at<clock_timestamp()-interval '7 days' AS old FROM bot_requests WHERE id=$1", [second])).rows[0].old;
  assert.equal(aged, true);
  assert.equal((await readBrowserBotInbox(f.client, f.session)).count, 0);
  await assert.rejects(reviewBrowserBotRequest(f.client, f.session, second, { decision: "accepted", client_operation_id: crypto.randomUUID() }, REVIEW_ON), isReview("review_not_allowed"));
});

test("OK on a changed Task records the review only and reports task_update_skipped", { skip: !authzDbUrl() }, async t => {
  const f = await fixture(t);
  const id = await f.complete("task", f.tasks[1]);
  const shown = (await readBrowserBotInbox(f.client, f.session)).items[0].task_version;
  await f.admin("UPDATE tasks SET title='編集済み',updated_at=clock_timestamp() WHERE id=$1", [f.tasks[1]]);
  const ok = await reviewBrowserBotRequest(f.client, f.session, id, { decision: "accepted", client_operation_id: crypto.randomUUID(), expected_task_version: shown }, REVIEW_ON);
  assert.equal(ok.task_update, "skipped");
  assert.equal((await f.admin("SELECT status FROM tasks WHERE id=$1", [f.tasks[1]])).rows[0].status, "in_progress");
  assert.equal((await f.admin("SELECT owner_review FROM bot_requests WHERE id=$1", [id])).rows[0].owner_review, "accepted");
});

test("redo saves one reply to the same target and connection in the same transaction", { skip: !authzDbUrl() }, async t => {
  const f = await fixture(t);
  const id = await f.complete("task", f.tasks[2]);
  await assert.rejects(reviewBrowserBotRequest(f.client, f.session, id, { decision: "redo", client_operation_id: crypto.randomUUID() }, REVIEW_ON), e => e.name === "ZodError");
  await assert.rejects(reviewBrowserBotRequest(f.client, f.session, id, { decision: "redo", note: "あ".repeat(501), client_operation_id: crypto.randomUUID() }, REVIEW_ON), e => e.name === "ZodError");
  await assert.rejects(reviewBrowserBotRequest(f.client, f.session, id, { decision: "accepted", note: "x", client_operation_id: crypto.randomUUID() }, REVIEW_ON), e => e.name === "ZodError");
  // A failing reply rolls the review back too.
  await f.admin("UPDATE bot_connections SET revoked_at=clock_timestamp() WHERE id=$1", [f.connectionId]);
  await assert.rejects(reviewBrowserBotRequest(f.client, f.session, id, { decision: "redo", note: "短く", client_operation_id: crypto.randomUUID() }, REVIEW_ON), e => e.code === "target_unavailable");
  assert.equal((await f.admin("SELECT owner_review FROM bot_requests WHERE id=$1", [id])).rows[0].owner_review, null);
  await f.admin("UPDATE bot_connections SET revoked_at=NULL WHERE id=$1", [f.connectionId]);
  const op = crypto.randomUUID();
  const redo = await reviewBrowserBotRequest(f.client, f.session, id, { decision: "redo", note: "  もっと短く  ", client_operation_id: op }, REVIEW_ON);
  assert.equal(redo.reply.request_mode, "overnight");
  const row = (await f.admin(`SELECT r.reply_to_request_id::text AS parent, r.connection_id::text AS connection, r.source_task_id::text AS task, r.instruction,
    r.state, p.owner_review, p.owner_review_note FROM bot_requests r JOIN bot_requests p ON p.id=r.reply_to_request_id WHERE r.id=$1`, [redo.reply.id])).rows[0];
  assert.equal(row.parent, id); assert.equal(row.connection, f.connectionId); assert.equal(row.task, f.tasks[2]); assert.equal(row.state, "pending");
  assert.ok(row.instruction.startsWith("やり直し：もっと短く\n\n【朝までの制作パック】"));
  assert.equal(row.owner_review, "redo"); assert.equal(row.owner_review_note, "もっと短く");
  const replay = await reviewBrowserBotRequest(f.client, f.session, id, { decision: "redo", note: "もっと短く", client_operation_id: op }, REVIEW_ON);
  assert.equal(replay.replayed, true); assert.equal(replay.reply.id, redo.reply.id);
  // With off the reply is a deadline request at the recommended time.
  const next = await f.complete("task", f.tasks[3]);
  await f.admin("UPDATE bot_requests SET state='cancelled',cancelled_at=clock_timestamp() WHERE id=$1", [redo.reply.id]);
  const deadline = await reviewBrowserBotRequest(f.client, f.session, next, { decision: "redo", note: "別案で", client_operation_id: crypto.randomUUID() }, { overnight: false, canNotify: () => false });
  assert.equal(deadline.reply.request_mode, "deadline"); assert.ok(deadline.reply.due_at);
});

test("the database lets only the owner's browser set a review once, with nothing else changed", { skip: !authzDbUrl() }, async t => {
  const f = await fixture(t);
  const id = await f.complete("task", f.tasks[0]);
  const attempt = async (actor, subject, sql, args) => {
    await f.client.query("SAVEPOINT review_try");
    try {
      await f.client.query("SELECT set_config('renote.bot_request_actor',$1,true),set_config('renote.bot_subject',$2,true)", [actor, subject]);
      const result = await f.client.query(sql, args);
      await f.client.query("RELEASE SAVEPOINT review_try");
      return result.rowCount;
    } catch (error) { await f.client.query("ROLLBACK TO SAVEPOINT review_try"); throw error; }
  };
  await f.client.query("BEGIN");
  const set = "UPDATE bot_requests SET owner_review='accepted',owner_reviewed_at=clock_timestamp(),owner_review_operation_id=gen_random_uuid()";
  assert.equal(await attempt("bot", f.owner.subject, `${set} WHERE id=$1`, [id]), 0);
  const other = await f.user("review_db_other");
  assert.equal(await attempt("browser", other.subject, `${set} WHERE id=$1`, [id]), 0);
  await assert.rejects(attempt("browser", f.owner.subject, `${set},result_status='x' WHERE id=$1`, [id]), e => e.code === "42501");
  await assert.rejects(attempt("browser", f.owner.subject, `${set},owner_review_note='x' WHERE id=$1`, [id]), e => e.code === "23514");
  await assert.rejects(attempt("browser", f.owner.subject, "UPDATE bot_requests SET instruction='x' WHERE id=$1", [id]), e => e.code === "42501");
  assert.equal(await attempt("browser", f.owner.subject, `${set} WHERE id=$1`, [id]), 1);
  assert.equal(await attempt("browser", f.owner.subject, "UPDATE bot_requests SET owner_review='redo',owner_review_note='x' WHERE id=$1", [id]), 0);
  await f.client.query("ROLLBACK");
  // Readers and API roles have no access to review columns.
  const denied = (await f.admin(`SELECT bool_or(has_column_privilege(r,'public.bot_requests','owner_review_note','SELECT,UPDATE')) AS any
    FROM unnest(ARRAY['anon','authenticated','service_role','workers_reader','renote_prod_workers_reader']) r`)).rows[0].any;
  assert.equal(denied, false);
});

test("SQL missing makes the inbox unavailable; the review SQL is re-runnable and verifies", { skip: !authzDbUrl() }, async t => {
  const f = await fixture(t);
  const legacy = { query: (sql, params) => String(sql).includes("owner_review_operation_id'))=4") ? Promise.resolve({ rows: [{ ready: false, assignee: true }] }) : f.client.query(sql, params) };
  await assert.rejects(readBrowserBotInbox(legacy, f.session), e => e instanceof BotInboxUnavailableError);
  await f.admin(file("add-bot-request-conversations-production.sql"));
  await f.admin(file("add-bot-request-reviews-production.sql"));
  await f.admin(file("add-bot-request-reviews-production.sql"));
  assert.deepEqual(Object.values((await f.admin(file("verify-bot-request-reviews-production.sql"))).rows[0]), [true, true, true, true, true]);
  const base = (await f.admin(file("verify-bot-requests-production.sql"))).rows[0];
  assert.ok(Object.values(base).every(v => v === true));
  const policy = (await f.admin("SELECT qual FROM pg_policies WHERE tablename='bot_requests' AND policyname='renote_prod_workers_writer_requests_transition'")).rows[0].qual;
  assert.equal(policy.split("owner_review IS NULL").length - 1, 1);
});

test("inbox pages past twenty without losing microsecond ties or exposing another owner", { skip: !authzDbUrl() }, async t => {
  const f = await fixture(t);
  const ids = [];
  for (let i = 0; i < 25; i++) ids.push(await f.complete("document", f.documentId, `下書き${i}`));
  const base = (await f.admin("SELECT date_trunc('milliseconds',clock_timestamp())+interval '1 second' AS at")).rows[0].at;
  for (let i = 0; i < ids.length; i++)
    await f.admin("UPDATE bot_requests SET completed_at=$2::timestamptz+$3::int*interval '1 microsecond' WHERE id=$1", [ids[i], base, i]);
  const first = await readBrowserBotInbox(f.client, f.session);
  assert.equal(first.count, 25);
  assert.deepEqual(first.items.map(i => i.id), ids.slice(5).reverse());
  assert.ok(first.next_cursor);
  const next = await readBrowserBotInbox(f.client, f.session, first.next_cursor);
  assert.deepEqual(next.items.map(i => i.id), ids.slice(0, 5).reverse());
  assert.equal(next.next_cursor, null);
  assert.equal(new Set([...first.items, ...next.items].map(i => i.id)).size, 25);
  const other = await f.user("review_other");
  assert.deepEqual(await readBrowserBotInbox(f.client, { ...f.session, subject: other.subject }, first.next_cursor), { items: [], count: 0, next_cursor: null });
});

test("task_completed is emitted after commit only for a new approval, never replay or Document OK", { skip: !authzDbUrl() }, async t => {
  const f = await fixture(t);
  const id = await f.complete();
  const card = (await readBrowserBotInbox(f.client, f.session)).items[0];
  const steps = [];
  const observed = { query(sql, ...args) { steps.push(typeof sql === "string" ? sql : sql.text); return f.client.query(sql, ...args); } };
  const input = { decision: "accepted", client_operation_id: crypto.randomUUID(), expected_task_version: card.task_version };
  await reviewBrowserBotRequest(observed, f.session, id, input, REVIEW_ON);
  const emit = steps.findIndex(s => s.startsWith("INSERT INTO product_events"));
  assert.ok(emit > steps.indexOf("COMMIT") && steps.indexOf("COMMIT") >= 0);
  const events = () => f.admin("SELECT event_name,properties FROM product_events WHERE user_id=$1 AND event_name='task_completed'", [f.owner.id]).then(r => r.rows);
  assert.deepEqual(await events(), [{ event_name: "task_completed", properties: { task_id: f.tasks[0], project_id: f.projectId } }]);
  await reviewBrowserBotRequest(f.client, f.session, id, input, REVIEW_ON);
  const document = await f.complete("document", f.documentId);
  assert.equal((await reviewBrowserBotRequest(f.client, f.session, document, { decision: "accepted", client_operation_id: crypto.randomUUID() }, REVIEW_ON)).task_update, "not_applicable");
  const skipped = await f.complete("task", f.tasks[1]);
  assert.equal((await reviewBrowserBotRequest(f.client, f.session, skipped, { decision: "accepted", client_operation_id: crypto.randomUUID() }, REVIEW_ON)).task_update, "skipped");
  const redo = await f.complete("task", f.tasks[2]);
  await reviewBrowserBotRequest(f.client, f.session, redo, { decision: "redo", note: "短く", client_operation_id: crypto.randomUUID() }, REVIEW_ON);
  assert.equal((await events()).length, 1);
});

test("telemetry failure cannot undo a committed review, and a rolled-back approval emits nothing", { skip: !authzDbUrl() }, async t => {
  const f = await fixture(t);
  t.mock.method(console, "warn", () => {});
  const id = await f.complete();
  const input = { decision: "accepted", client_operation_id: crypto.randomUUID(), expected_task_version: await f.version("task", f.tasks[0]) };
  let committed = false, attempted = false;
  const brokenEvent = { async query(sql, ...args) {
    const text = typeof sql === "string" ? sql : sql.text;
    if (text.startsWith("INSERT INTO product_events")) { attempted = true; assert.ok(committed); throw new Error("fixture telemetry unavailable"); }
    const result = await f.client.query(sql, ...args);
    if (text === "COMMIT") committed = true;
    return result;
  } };
  assert.equal((await reviewBrowserBotRequest(brokenEvent, f.session, id, input, REVIEW_ON)).task_update, "approved");
  assert.equal(attempted, true);
  assert.equal((await f.admin("SELECT owner_review FROM bot_requests WHERE id=$1", [id])).rows[0].owner_review, "accepted");
  const failed = await f.complete("task", f.tasks[1]);
  const nextInput = { ...input, client_operation_id: crypto.randomUUID(), expected_task_version: await f.version("task", f.tasks[1]) };
  const beforeTask = (await f.admin("SELECT status FROM tasks WHERE id=$1", [f.tasks[1]])).rows[0];
  let emitted = false;
  const brokenReview = { query(sql, ...args) {
    const text = typeof sql === "string" ? sql : sql.text;
    if (text.startsWith("INSERT INTO product_events")) emitted = true;
    if (text.includes("SET owner_review=")) throw new Error("fixture review write failed");
    return f.client.query(sql, ...args);
  } };
  await assert.rejects(reviewBrowserBotRequest(brokenReview, f.session, failed, nextInput, REVIEW_ON), /fixture review/);
  assert.equal(emitted, false);
  assert.deepEqual((await f.admin("SELECT status FROM tasks WHERE id=$1", [f.tasks[1]])).rows[0], beforeTask);
  assert.equal((await f.admin("SELECT owner_review FROM bot_requests WHERE id=$1", [failed])).rows[0].owner_review, null);
});

test("the owner's inbox retains the review but hides a moved or closed result", {skip: !authzDbUrl()}, async t => {
  const f = await fixture(t);
  const id = await f.complete();
  const card = async () => (await readBrowserBotInbox(f.client,f.session)).items.find(row=>row.id===id);
  const draft = (await card()).result_id;
  assert.ok(draft);
  await f.admin("UPDATE documents SET project_id=NULL WHERE id=$1",[draft]);
  assert.equal((await card()).result_id,null);
  assert.equal((await card()).result_title,null);
  await f.admin("UPDATE tasks SET project_id=NULL WHERE id=$1",[f.tasks[0]]);
  assert.equal((await card()).result_id,draft);
  await f.admin("UPDATE documents SET closed_at=now() WHERE id=$1",[draft]);
  assert.equal((await card()).result_id,null);
  assert.equal((await card()).result_title,null);
});

for (const change of ["task", "draft", "both", "closed", "protected"]) {
  test(`OK only records the review after a change since display: ${change}`, {skip: !authzDbUrl()}, async t => {
    const f = await fixture(t);
    const id = await f.complete();
    const card = async () => (await readBrowserBotInbox(f.client, f.session)).items.find(row => row.id === id);
    const {result_id: draft, task_version: shown} = await card();
    assert.ok(draft && shown);
    if (change === "task" || change === "both") await f.admin("UPDATE tasks SET project_id=NULL WHERE id=$1", [f.tasks[0]]);
    if (change === "draft" || change === "both") await f.admin("UPDATE documents SET project_id=NULL WHERE id=$1", [draft]);
    if (change === "closed") await f.admin("UPDATE documents SET closed_at=now() WHERE id=$1", [draft]);
    if (change === "protected") await f.admin("UPDATE documents SET protection_enabled=true,excerpt='',excerpt_ciphertext='SECRET',protection_key_version=1,protected_at=now() WHERE id=$1", [draft]);
    const refreshed = await card();
    assert.equal(refreshed.task_status, null);
    assert.equal(refreshed.task_version, null);
    assert.equal(refreshed.result_id, change === "both" ? draft : null);
    // Even a caller with the fresh version from the destination may not approve via the old request.
    const expected = change === "draft" || change === "closed" ? shown : await f.version("task", f.tasks[0]);
    const result = await reviewBrowserBotRequest(f.client, f.session, id, {
      decision: "accepted", client_operation_id: crypto.randomUUID(), expected_task_version: expected,
    }, REVIEW_ON);
    assert.equal(result.task_update, "skipped");
    assert.equal((await f.admin("SELECT owner_review FROM bot_requests WHERE id=$1", [id])).rows[0].owner_review, "accepted");
    assert.equal((await f.admin("SELECT status FROM tasks WHERE id=$1", [f.tasks[0]])).rows[0].status, "in_progress");
    assert.equal((await f.admin("SELECT 1 FROM task_status_events WHERE task_id=$1 AND to_status='approved'", [f.tasks[0]])).rowCount, 0);
  });
}

test("document inbox keeps the request but hides the title and link of a moved draft", {skip: !authzDbUrl()}, async t => {
  const f = await fixture(t);
  const id = await f.complete("document", f.documentId);
  const card = async () => (await readBrowserBotInbox(f.client, f.session)).items.find(row => row.id === id);
  const draft = (await card()).result_id;
  assert.ok(draft);
  await f.admin("UPDATE documents SET project_id=NULL,title='移動先の題名' WHERE id=$1", [draft]);
  const moved = await card();
  assert.equal(moved.result_id, null);
  assert.equal(moved.result_title, null);
});

if (process.env.AUTHZ_CONTEXT_SCHEMA==="phase2") test("phase 2 sheet remains a valid source through delivery, history and receipt", {skip: !authzDbUrl()}, async t=>{
  const f=await fixture(t);
  const {previewBrowserBotRequest,listBrowserBotRequests,readBrowserBotConversation}=await import("../src/bot-requests.ts");
  const {createSheetTemplate}=await import("../../shared/document-sheet.ts");
  const sheet=(await f.admin(`INSERT INTO documents(user_id,project_id,title,document_type,document_kind,post_format,publication_status,content_format,excerpt,generated_at,created_at,updated_at)
    VALUES($1,$2,'予定','draft','knowledge','article','draft','sheet','',now(),now(),now()) RETURNING id::text`,[f.owner.id,f.projectId])).rows[0].id;
  await f.admin("INSERT INTO document_sheets(document_id,user_id,data) VALUES($1,$2,$3)",[sheet,f.owner.id,createSheetTemplate("shot-list")]);
  const source={source_kind:"document",source_id:sheet};
  assert.ok((await previewBrowserBotRequest(f.client,f.session,source)).version);
  const id=await f.complete("document",sheet,"シートの結果");
  const page=await listBrowserBotRequests(f.client,f.session,source,true);
  assert.equal(page.requests[0].id,id);
  const result=(await readBrowserBotConversation(f.client,f.session,id)).requests[0];
  assert.equal(result.result_title,"シートの結果");
  const card=(await readBrowserBotInbox(f.client,f.session)).items[0];
  assert.equal(card.result_id,result.result_id);
  assert.ok(card.result_id);
  const ok=await reviewBrowserBotRequest(f.client,f.session,id,{decision:"accepted",client_operation_id:crypto.randomUUID()},REVIEW_ON);
  assert.equal(ok.task_update,"not_applicable");
  const status=await f.admin("SELECT context_document_visible($1,$2) AS indexable",[f.owner.id,sheet]);
  assert.equal(status.rows[0].indexable,false);
});

async function ownerPages(f, requestId) {
  const env = {
    BOT_REQUESTS_UI_ENABLED:"true", BOT_REQUEST_CONVERSATIONS_ENABLED:"true", BOT_INBOX_ENABLED:"true",
    SUPABASE_URL:"https://fixture.supabase.co", SUPABASE_JWT_SECRET:crypto.randomUUID()+crypto.randomUUID(),
    BOT_OAUTH_ENABLED:"true", OAUTH_KV:{}, BOT_OAUTH_STATE:{}, BOT_OAUTH_RATE:{limit:async()=>({success:true})},
  };
  const token=await new SignJWT({role:"authenticated"}).setProtectedHeader({alg:"HS256"})
    .setSubject(f.owner.subject).setIssuer(env.SUPABASE_URL+"/auth/v1").setAudience("authenticated")
    .setExpirationTime("5m").sign(new TextEncoder().encode(env.SUPABASE_JWT_SECRET));
  const get=async path=>{
    const response=await handleBotRequests(new Request("https://api.example/api/v1/bot/"+path,
      {headers:{authorization:"Bearer "+token}}),env,fetch,(_,run)=>run(f.client));
    assert.equal(response.status,200);
    return response.json();
  };
  const inbox=await get("inbox");
  const history=await get("requests?source_kind=task&source_id="+f.tasks[0]);
  const entry=history.requests.find(r=>r.id===requestId);
  const thread=await get("requests?conversation_id="+entry.conversation_id);
  return [inbox.items.find(i=>i.id===requestId).result_href,entry.result_href,
    thread.requests.find(i=>i.id===requestId).result_href,history.latest_draft_href];
}

if (process.env.AUTHZ_CONTEXT_SCHEMA==="phase2") for(const scenario of [
  "closed","protected","deleted","attachment protected","delivered attachment","delivered previous",
]) test("phase 2 delivery tracks only returned material through receipt and history: "+scenario,{skip:!authzDbUrl()},async t=>{
  const f=await fixture(t);
  const attached=scenario.includes("attachment"), delivered=scenario.startsWith("delivered");
  const hide=async id=>{
    if(scenario==="closed") return f.admin("UPDATE documents SET closed_at=now() WHERE id=$1",[id]);
    if(scenario==="deleted") return f.admin("DELETE FROM documents WHERE id=$1",[id]);
    return f.admin("UPDATE documents SET protection_enabled=true,excerpt='',excerpt_ciphertext=$2,protection_key_version=1,protected_at=now() WHERE id=$1",[id,"protected-fixture"]);
  };
  let requestId,source;
  if(attached){
    source=f.documentId;
    const request=await createBrowserBotRequest(f.client,f.session,{client_operation_id:crypto.randomUUID(),
      connection_id:f.connectionId,source_kind:"task",source_id:f.tasks[0],expected_source_version:await f.version("task",f.tasks[0]),
      operation:"create_document_draft",request_mode:"overnight",reference_document_ids:[source]},ON);
    requestId=request.id;
    if(!delivered) await hide(source);
  } else {
    const first=await f.complete();
    source=(await readBrowserBotInbox(f.client,f.session)).items[0].result_id;
    if(!delivered) await hide(source);
    const redo=await reviewBrowserBotRequest(f.client,f.session,first,
      {decision:"redo",client_operation_id:crypto.randomUUID(),note:"タスクだけで作り直す"},REVIEW_ON);
    requestId=redo.reply.id;
  }
  const tk=await f.token();
  const receive=async()=>useBotConnection(f.client,tk,["bot_requests:read"],async(actor,db)=>{
    const page=await queryBotRequests(db,actor,{view:"pending",mode:"overnight",limit:10},null,ON);
    return page.items.find(i=>i.id===requestId);
  });
  const gotReference=item=>attached?item.instruction.includes("/documents/"+source):item.reply_to_result_id===source;
  await f.admin(file("add-context-index-production.sql"));
  assert.equal(gotReference(await receive()),delivered);
  if(delivered) await hide(source);
  await f.admin(file("add-context-index-production.sql"));
  const item=await receive();
  assert.equal(gotReference(item),false);
  const write=()=>useBotConnection(f.client,tk,["documents:draft:create"],(actor,db)=>runBotWrite(db,actor,"create_document_draft",
    {request_id:item.write_request_id,bot_request_id:item.id,project_id:item.project_id,title:"新稿",body:"新しい本文"},
    crypto.randomUUID(),new AbortController().signal,undefined,{botRequestsEnabled:true}));
  const result=await write();
  for(const reapply of [false,true]) {
    if(reapply) await f.admin(file("add-context-index-production.sql"));
    const hrefs=await ownerPages(f,requestId);
    if(delivered) assert.deepEqual(hrefs,[null,null,null,null]);
    else {
      assert.deepEqual(hrefs,Array(4).fill("/documents/"+result.id));
      const opened=await queryDocumentShow(f.client,f.owner.id,hrefs[0].split("/").pop());
      assert.equal(opened.document.body,"新しい本文");
      assert.equal((await write()).id,result.id);
    }
  }
  await f.admin("DELETE FROM bot_requests WHERE user_id=$1",[f.owner.id]);
  const link=await f.admin("SELECT FROM context_index_links WHERE owner_id=$1 AND child_kind='document' AND child_id=$2 AND parent_kind='document' AND parent_id=$3",[f.owner.id,result.id,source]);
  assert.equal(link.rowCount,Number(delivered));
});
