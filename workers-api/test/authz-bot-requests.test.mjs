import { requestContextSql } from "./helpers/authz-context-schema.mjs";
import { seedBotPasskeyProof } from "./helpers/bot-connection-fixture.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Pool } from "pg";
import { SignJWT } from "jose";
import { withBotManagementDb } from "../src/bot-management-db.ts";
import { handleBotRequests } from "../src/bot-request-http.ts";
import { authzSchemaSql } from '../scripts/schema-source.mjs';
import { authzDbUrl, authzInitOnce, makeAuthzDb, seedUser, seedProject, seedTask, seedMemo, seedChannel, seedCalendarList, seedDocument } from "./helpers/authz-db.mjs";
import { queryBotDocument, queryBotDocuments, documentListSchema } from "../src/bot-documents.ts";
import { handleBotMcp } from "../src/bot-mcp.ts";
import { bindAssigneeRoute, createMcpBotRequest, createBrowserBotRequest, listBrowserBotRequests, cancelBrowserBotRequest, previewBrowserBotRequest, listBrowserBotAssignees, BotRequestError, readBrowserBotConversation, queryBotRequests, botRequestReadSchema } from "../src/bot-requests.ts";
import { requestFingerprint } from "../src/idempotency.ts";
import { notifySavedBotRequest } from "../src/bot-request-wake.ts";
import { BOT_REQUEST_WAKE_BODY } from "../src/bot-request-webhook.ts";
import { createBotConnection, revokeBotConnection, useBotConnection } from "../src/bot-connections.ts";
import { runBotWrite, BotWriteError, LinkedRequestIdMismatch } from "../src/bot-writes.ts";
const file = n => readFileSync(new URL(`../sql/${n}`,import.meta.url),"utf8");
const ddl = file("create-bot-requests-production.sql")+file("create-bot-request-wakeups-production.sql")+file("prune-bot-requests-production.sql")+file("add-bot-assignee-routes-production.sql")+file("add-muse-mcp-production.sql")+file("add-bot-request-conversations-production.sql");
const roles = ["renote_workers_writer","renote_prod_workers_writer","workers_reader","renote_prod_workers_reader","anon","authenticated","service_role"];
const setup = `DO $$ DECLARE r text; BEGIN FOREACH r IN ARRAY ARRAY[${roles.map(r=>`'${r}'`).join(',')}] LOOP
 IF to_regrole(r) IS NULL THEN EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOBYPASSRLS',r); END IF; END LOOP; END $$;
 GRANT USAGE ON SCHEMA public TO ${roles.join(',')};
 GRANT SELECT ON users,withdrawn_users,withdrawal_storage_cleanups,projects,tasks,documents,project_status_options,task_status_events TO renote_workers_writer,renote_prod_workers_writer;
 GRANT UPDATE(name) ON projects TO renote_workers_writer,renote_prod_workers_writer;
 GRANT UPDATE(title) ON tasks,documents TO renote_workers_writer,renote_prod_workers_writer;
 GRANT INSERT(user_id,project_id,title,excerpt,source_task_id,document_type,document_kind,post_format,publication_status,generated_at,created_at,updated_at) ON documents TO renote_workers_writer,renote_prod_workers_writer;
 GRANT UPDATE(status,updated_at,project_status_option_id) ON tasks TO renote_workers_writer,renote_prod_workers_writer;
 GRANT INSERT(task_id,event_type,from_status,to_status,created_at,updated_at) ON task_status_events TO renote_workers_writer,renote_prod_workers_writer;
 GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO renote_workers_writer,renote_prod_workers_writer;`;
const is = code => e => e instanceof BotRequestError && e.code===code;
async function fixture(t,role="renote_prod_workers_writer") {
 const {client,pool}=await makeAuthzDb();
 t.after(async()=>{await client.query("ROLLBACK");await client.query("RESET ROLE");client.release()});
 await authzInitOnce(client,"public._bot_requests_fixture",setup+file("create-bot-connections-production.sql")+file("create-bot-writes-production.sql")+ddl + requestContextSql(file));
 const userId=await seedUser(client,"request_owner");
 const subject=(await client.query("SELECT supabase_id::text FROM users WHERE id=$1",[userId])).rows[0].supabase_id;
 const session={kind:"browser",subject,role:"authenticated",claims:{}};
 const projectId=await seedProject(client,userId,"P");
 const taskId=await seedTask(client,userId,{projectId});
 const documentId=await seedDocument(client,userId,{projectId});
 const connectionId=crypto.randomUUID();
 // The fixture stores the scope directly. Advertisement stays behind MCP_BOT_REQUESTS_ENABLED.
 await client.query(`INSERT INTO bot_connections(id,user_id,supabase_subject,client_id,provider_grant_id,scopes,expires_at)
 VALUES($1,$2,$3,'fixture',$4,ARRAY['tasks:read','resume:read','documents:draft:create','tasks:status:update','bot_requests:read'],clock_timestamp()+interval '1 hour')`,[connectionId,userId,subject,crypto.randomUUID()]);
 const version=async(kind="task",id=taskId)=>(await admin(`SELECT xmin::text||':'||to_char(updated_at,'YYYY-MM-DD"T"HH24:MI:SS.US')||'Z' AS version FROM ${kind==="task"?"tasks":"documents"} WHERE id=$1`,[id])).rows[0].version;
 const admin=async(sql,args=[])=>{await client.query("RESET ROLE");try{return await client.query(sql,args)}finally{await client.query(`SET ROLE ${role}`)}};
 await client.query(`SET ROLE ${role}`);
 const user=async(name)=>{await client.query("RESET ROLE");try{const id=await seedUser(client,name);const subject=(await client.query("SELECT supabase_id::text FROM users WHERE id=$1",[id])).rows[0].supabase_id;return {id,subject}}finally{await client.query(`SET ROLE ${role}`)}};
 const input=async(patch={})=>({client_operation_id:crypto.randomUUID(),connection_id:connectionId,source_kind:"task",source_id:taskId,expected_source_version:patch.expected_source_version??await version(patch.source_kind??"task",patch.source_id??taskId),operation:"create_document_draft",instruction:"安全な下書きを作る",...patch});
 return {client,pool,user,role,userId,subject,session,projectId,taskId,documentId,connectionId,version,admin,input,
  create:async(body)=>createBrowserBotRequest(client,session,body??await input()),
  list:()=>listBrowserBotRequests(client,session),cancel:id=>cancelBrowserBotRequest(client,session,id)};
}
for(const role of ["renote_workers_writer","renote_prod_workers_writer"]) {
 test(`${role}: save/replay/history/cancel are owner-only and redact private payload from summaries`,{skip:!authzDbUrl()},async t=>{
  const f=await fixture(t,role),body=await f.input(),saved=await f.create(body);
  assert.equal(saved.state,"pending");assert.equal(saved.source_id,f.taskId);
  assert.equal((await f.create({...body})).id,saved.id);
  await assert.rejects(f.create({...body,instruction:"変更"}),is("request_id_conflict"));
  await assert.rejects(f.create(),is("pending_request_exists"));
  const rows=(await f.list()).requests;
  assert.deepEqual(Object.keys(rows[0]).sort(),["connection_disconnected","connection_id","created_by_bot","created_at","expires_at","id","instruction","operation","result_id","result_status","source_id","source_kind","state","target_status","wake_state"].sort());
  for (const hidden of ["fingerprint","source_snapshot","user_id","supabase_subject","write_request_id"]) assert.equal(Object.hasOwn(rows[0], hidden), false);
  assert.equal(rows.length,1);
  const other=await f.user("request_other");
  const session={...f.session,subject:other.subject};
  assert.equal((await listBrowserBotRequests(f.client,session)).requests.length,0);
  await assert.rejects(cancelBrowserBotRequest(f.client,session,saved.id),is("target_unavailable"));
  await f.admin("UPDATE bot_connections SET revoked_at=clock_timestamp() WHERE id=$1",[f.connectionId]);
  assert.equal((await f.list()).requests.length,1);
  assert.equal((await f.cancel(saved.id)).state,"cancelled");
  assert.equal((await f.cancel(saved.id)).state,"cancelled");
  await assert.rejects(f.create(body),is("target_unavailable"));
 });
 test(`${role}: RLS rejects missing/wrong actor/subject and immutable fields`,{skip:!authzDbUrl()},async t=>{
  const f=await fixture(t,role),saved=await f.create();
  assert.equal((await f.client.query("SELECT * FROM bot_requests")).rows.length,0);
  await f.client.query("BEGIN");
  await f.client.query("SELECT set_config('renote.bot_subject',$1,true),set_config('renote.bot_request_actor','bot',true)",[f.subject]);
  assert.equal((await f.client.query("SELECT * FROM bot_requests")).rows.length,0);
  await f.client.query("SELECT set_config('renote.bot_request_actor','browser',true),set_config('renote.bot_subject',$1,true)",[crypto.randomUUID()]);
  assert.equal((await f.client.query("SELECT * FROM bot_requests")).rows.length,0);
  await f.client.query("ROLLBACK");
  for(const column of ["user_id","connection_id","instruction","source_snapshot","write_request_id","created_at"])
   await assert.rejects(f.client.query(`UPDATE bot_requests SET ${column}=${column} WHERE id=$1`,[saved.id]),e=>e.code==="42501");
  assert.equal((await f.client.query("UPDATE bot_requests SET result_id=result_id WHERE id=$1 RETURNING id",[saved.id])).rowCount,0);
 });
}
test("source/project ownership, scope, version, status and snapshot are checked before saving",{skip:!authzDbUrl()},async t=>{
 const f=await fixture(t);
 const foreign=await f.user("request_foreign");
 const memberProject=await f.admin("INSERT INTO projects(user_id,name,last_activity_at,created_at,updated_at) VALUES($1,'foreign',now(),now(),now()) RETURNING id::text",[foreign.id]);
 await f.admin("INSERT INTO project_memberships(project_id,user_id,created_at,updated_at) VALUES($1,$2,now(),now())",[memberProject.rows[0].id,f.userId]);
 await f.admin("UPDATE tasks SET project_id=$1 WHERE id=$2",[memberProject.rows[0].id,f.taskId]);
 await assert.rejects(f.create(),is("target_unavailable"));
 await f.admin("UPDATE tasks SET project_id=$1 WHERE id=$2",[f.projectId,f.taskId]);
 await assert.rejects(f.create(await f.input({expected_source_version:"1:2000-01-01T00:00:00.000000Z"})),is("version_conflict"));
 await f.admin("UPDATE tasks SET status='approved' WHERE id=$1",[f.taskId]);
 await assert.rejects(f.create(await f.input({operation:"set_task_status",target_status:"pending"})),is("status_not_allowed"));
 await f.admin("UPDATE bot_connections SET scopes=ARRAY['tasks:read','documents:draft:create'] WHERE id=$1",[f.connectionId]);
 await assert.rejects(f.create(),is("target_unavailable"));
});
test("attachments are bounded server snapshots and are absent unless explicitly selected",{skip:!authzDbUrl()},async t=>{
 const f=await fixture(t); await f.admin("UPDATE documents SET excerpt='本人が選んだ本文' WHERE id=$1",[f.documentId]);
 const body=await f.input({source_kind:"document",source_id:f.documentId,expected_source_version:await f.version("document",f.documentId)});
 const first=await f.create(body);
 assert.equal((await f.admin("SELECT source_snapshot FROM bot_requests WHERE id=$1",[first.id])).rows[0].source_snapshot,null);
 await f.cancel(first.id);
 const second=await f.create({...body,client_operation_id:crypto.randomUUID(),include_source_text:true});
 assert.ok((await f.admin("SELECT source_snapshot FROM bot_requests WHERE id=$1",[second.id])).rows[0].source_snapshot.includes("本人が選んだ本文"));
 await f.cancel(second.id);
 await f.admin("UPDATE documents SET excerpt=repeat('あ',6000) WHERE id=$1",[f.documentId]);
 await assert.rejects(f.create({...body,client_operation_id:crypto.randomUUID(),include_source_text:true,expected_source_version:await f.version("document",f.documentId)}),is("snapshot_too_large"));
});
for (const role of ["renote_workers_writer","renote_prod_workers_writer"]) test(`${role}: selected Task text is snapshotted and delivered without Task read scope`,{skip:!authzDbUrl()},async t=>{
 const f=await fixture(t,role),scopes=["documents:read","documents:draft:create","bot_requests:read"];
 await f.admin("UPDATE bot_connections SET scopes=$2::text[] WHERE id=$1",[f.connectionId,scopes]);
 await f.admin("UPDATE tasks SET title='Task',objective='保存した目的',description='保存した判断\n問題と成果',source_memo_text='作成時の説明' WHERE id=$1",[f.taskId]);
 const expected="Task\n\n目的\n保存した目的\n\n判断・問題・成果\n保存した判断\n問題と成果\n\n説明\n作成時の説明";
 const preview=await previewBrowserBotRequest(f.client,f.session,{source_kind:"task",source_id:f.taskId});
 assert.equal(preview.attachment_bytes,4);
 assert.equal(preview.task_body_attachment_bytes,Buffer.byteLength(expected));
 assert.equal(preview.task_body_supported,true);
 assert.equal(Object.hasOwn(preview,"source_snapshot"),false);
 const hidden=await f.create(await f.input());
 assert.equal((await f.admin("SELECT source_snapshot FROM bot_requests WHERE id=$1",[hidden.id])).rows[0].source_snapshot,null);
 await f.cancel(hidden.id);
 const raw=await f.input({include_source_text:true,include_task_body:true}),saved=await f.create(raw);
 assert.equal((await f.admin("SELECT source_snapshot FROM bot_requests WHERE id=$1",[saved.id])).rows[0].source_snapshot,expected);
 await f.admin("UPDATE tasks SET description='依頼保存後の編集',updated_at=clock_timestamp() WHERE id=$1",[f.taskId]);
 assert.equal((await f.create(raw)).id,saved.id);
 const token=await tokenFor(f,scopes);
 const read=token=>useBotConnection(f.client,token,["bot_requests:read"],(actor,db)=>queryBotRequests(db,actor,{view:"pending",limit:20},null));
 const page=await read(token);
 assert.equal(page.items.length,1);assert.equal(page.items[0].source_snapshot,expected);
 assert.equal(page.items[0].source_snapshot_bytes,Buffer.byteLength(expected));
 assert.equal(page.items[0].source_snapshot_truncated,false);
 const otherConnection=crypto.randomUUID();
 await f.admin(`INSERT INTO bot_connections(id,user_id,supabase_subject,client_id,provider_grant_id,scopes,expires_at)
 VALUES($1,$2,$3,'fixture',$4,$5::text[],clock_timestamp()+interval '1 hour')`,[otherConnection,f.userId,f.subject,crypto.randomUUID(),scopes]);
 assert.equal((await read(await tokenFor(f,scopes,otherConnection))).items.length,0);
 const foreign=await f.user("snapshot_foreign");
 await assert.rejects(previewBrowserBotRequest(f.client,{...f.session,subject:foreign.subject},{source_kind:"task",source_id:f.taskId}),is("target_unavailable"));
 const stored=(await f.admin("SELECT scopes FROM bot_connections WHERE id=$1",[f.connectionId])).rows[0].scopes;
 assert.deepEqual(stored,scopes);
 const item=page.items[0];
 const draft=await useBotConnection(f.client,token,["documents:draft:create"],(actor,db)=>runBotWrite(db,actor,"create_document_draft",{
   request_id:item.write_request_id,bot_request_id:item.id,project_id:item.project_id,title:"本文の要約",body:"保存されたsnapshotに基づく結果",
 },crypto.randomUUID(),new AbortController().signal,undefined,{botRequestsEnabled:true}));
 const completed=(await f.admin("SELECT state,result_id::text FROM bot_requests WHERE id=$1",[saved.id])).rows[0];
 assert.equal(completed.state,"completed");assert.equal(completed.result_id,draft.id);
});

test("legacy Task requests keep title-only snapshots and old fingerprints",{skip:!authzDbUrl()},async t=>{
 const f=await fixture(t);
 await f.admin("UPDATE tasks SET title='Task',description='旧画面からは渡さない本文' WHERE id=$1",[f.taskId]);
 const raw=await f.input({include_source_text:true}),saved=await f.create(raw);
 const row=(await f.admin("SELECT source_snapshot,fingerprint FROM bot_requests WHERE id=$1",[saved.id])).rows[0];
 assert.equal(row.source_snapshot,"Task");
 assert.equal(row.fingerprint,requestFingerprint(raw));
 assert.equal((await f.create(raw)).id,saved.id);
 await assert.rejects(f.create(await f.input({include_source_text:false,include_task_body:true})),e=>e.name==="ZodError");
 await assert.rejects(f.create(await f.input({source_kind:"document",source_id:f.documentId,include_source_text:true,include_task_body:true})),e=>e.name==="ZodError");
});

test("Task snapshot preview and save agree at the UTF-8 limit, reject excess, and preserve empty/omitted bodies",{skip:!authzDbUrl()},async t=>{
 const f=await fixture(t);
 const preview=()=>previewBrowserBotRequest(f.client,f.session,{source_kind:"task",source_id:f.taskId});
 await f.admin("UPDATE tasks SET title='Task',objective='',description='',source_memo_text='' WHERE id=$1",[f.taskId]);
 assert.equal((await preview()).attachment_bytes,4);
 const empty=await f.create(await f.input({include_source_text:true,include_task_body:true}));
 assert.equal((await f.admin("SELECT source_snapshot FROM bot_requests WHERE id=$1",[empty.id])).rows[0].source_snapshot,"Task");
 await f.cancel(empty.id);
 const prefix="Task\n\n判断・問題・成果\n",remaining=16384-Buffer.byteLength(prefix);
 const body="あ".repeat(Math.floor(remaining/3))+"x".repeat(remaining%3);
 await f.admin("UPDATE tasks SET description=$2,updated_at=clock_timestamp() WHERE id=$1",[f.taskId,body]);
 assert.equal((await preview()).task_body_attachment_bytes,16384);
 const exact=await f.create(await f.input({include_source_text:true,include_task_body:true}));
 assert.equal((await f.admin("SELECT source_snapshot FROM bot_requests WHERE id=$1",[exact.id])).rows[0].source_snapshot,prefix+body);
 await f.cancel(exact.id);
 await f.admin("UPDATE tasks SET description=description||'あ',updated_at=clock_timestamp() WHERE id=$1",[f.taskId]);
 assert.equal((await preview()).task_body_attachment_bytes,16387);
 await assert.rejects(f.create(await f.input({include_source_text:true,include_task_body:true})),is("snapshot_too_large"));
 const omitted=await f.create(await f.input({include_source_text:false}));
 assert.equal((await f.admin("SELECT source_snapshot FROM bot_requests WHERE id=$1",[omitted.id])).rows[0].source_snapshot,null);
});

test("parallel resends return one request, and two different pending requests cannot race",{skip:!authzDbUrl()},async t=>{
 const f=await fixture(t),other=await f.pool.connect();t.after(()=>other.release());await other.query(`SET ROLE ${f.role}`);
 const body=await f.input();
 const results=await Promise.all([f.create(body),createBrowserBotRequest(other,f.session,body)]);
 assert.equal(results[0].id,results[1].id);
 await f.cancel(results[0].id);
 const one=await f.input(),two=await f.input();
 const race=await Promise.allSettled([f.create(one),createBrowserBotRequest(other,f.session,two)]);
 assert.equal(race.filter(r=>r.status==="fulfilled").length,1);
 assert.equal(race.filter(r=>r.status==="rejected"&&r.reason.code==="pending_request_exists").length,1);
 await other.query("RESET ROLE");
});
test("source/project/user removal deletes stored private snapshots rather than silently detaching requests",{skip:!authzDbUrl()},async t=>{
 const f=await fixture(t),first=await f.create();
 await f.admin("DELETE FROM tasks WHERE id=$1",[f.taskId]);
 assert.equal((await f.list()).requests.length,0);
 const second=await f.create(await f.input({source_kind:"document",source_id:f.documentId,expected_source_version:await f.version("document",f.documentId),include_source_text:true}));
 await f.admin("UPDATE documents SET project_id=NULL WHERE id=$1",[f.documentId]);
 await f.admin("DELETE FROM project_memberships WHERE project_id=$1",[f.projectId]);
 await f.admin("DELETE FROM projects WHERE id=$1",[f.projectId]);
 assert.equal((await f.admin("SELECT id FROM bot_requests WHERE id=ANY($1::uuid[])",[[first.id,second.id]])).rows.length,0);
 const last=await f.create(await f.input({source_kind:"document",source_id:f.documentId,expected_source_version:await f.version("document",f.documentId)}));
 await f.admin("DELETE FROM documents WHERE user_id=$1",[f.userId]);
 await f.admin("DELETE FROM users WHERE id=$1",[f.userId]);
 assert.equal((await f.admin("SELECT id FROM bot_requests WHERE id=$1",[last.id])).rows.length,0);
});
test("bootstrap upgrades old scope CHECK, repairs table/column grants and generic policies",{skip:!authzDbUrl()},async t=>{
 const f=await fixture(t);await f.admin("ALTER TABLE bot_connections DROP CONSTRAINT bot_connections_scopes_check");
 // No five-scope rows may exist while simulating the old constraint: use a NOT VALID old CHECK.
 await f.admin("ALTER TABLE bot_connections ADD CONSTRAINT bot_connections_scopes_check CHECK(cardinality(scopes)<=4) NOT VALID");
 await f.admin("GRANT SELECT,UPDATE ON bot_requests TO renote_prod_workers_reader; GRANT UPDATE(instruction),INSERT(created_at) ON bot_requests TO anon; CREATE POLICY generic_request_allow ON bot_requests USING(true) WITH CHECK(true)");
 await f.admin(ddl);await f.admin(ddl);
 for(const role of ["anon","authenticated","service_role","workers_reader","renote_prod_workers_reader"]){
  const r=(await f.admin("SELECT has_any_column_privilege($1,'public.bot_requests','SELECT,INSERT,UPDATE,REFERENCES') AS bad,has_table_privilege($1,'public.bot_requests','DELETE,TRUNCATE,TRIGGER') AS mutate",[role])).rows[0];
  assert.deepEqual(r,{bad:false,mutate:false});
 }
 assert.equal((await f.admin("SELECT count(*)::int AS n FROM pg_policies WHERE tablename='bot_requests' AND policyname='generic_request_allow'")).rows[0].n,0);
 // Revalidating the new CHECK proves pre-existing five-scope grants survive bootstrap upgrades.
 assert.equal((await f.admin("SELECT convalidated FROM pg_constraint WHERE conrelid='bot_connections'::regclass AND conname='bot_connections_scopes_check'")).rows[0].convalidated,true);
});

test("a generic permissive policy cannot reopen a cancelled request",{skip:!authzDbUrl()},async t=>{
 const f=await fixture(t),saved=await f.create();await f.cancel(saved.id);
 await f.admin("CREATE POLICY request_reharden_fixture ON bot_requests FOR ALL TO renote_prod_workers_writer USING(true) WITH CHECK(true)");
 await f.client.query("BEGIN");
 await f.client.query("SELECT set_config('renote.bot_subject',$1,true),set_config('renote.bot_request_actor','browser',true)",[f.subject]);
 const result=await f.client.query("UPDATE bot_requests SET state='pending',cancelled_at=NULL WHERE id=$1 RETURNING id",[saved.id]);
 await f.client.query("ROLLBACK");
 assert.equal(result.rowCount,0,"generic hardening must not bypass terminal cancellation");
 await f.admin("DROP POLICY request_reharden_fixture ON bot_requests");
});

test("direct writer INSERT cannot bind an own request to foreign source or the wrong Project",{skip:!authzDbUrl()},async t=>{
 const f=await fixture(t),saved=await f.create();await f.cancel(saved.id);
 const foreign=await f.user("foreign_source");
 const {rows:[task]}=await f.admin("INSERT INTO tasks(user_id,title,status,created_at,updated_at) VALUES($1,'private','pending',now(),now()) RETURNING id::text",[foreign.id]);
 for(const [source,project] of [[task.id,null],[f.taskId,null]]){
  await f.client.query("BEGIN");
  await f.client.query("SELECT set_config('renote.bot_subject',$1,true),set_config('renote.bot_request_actor','browser',true)",[f.subject]);
  await assert.rejects(f.client.query(`INSERT INTO bot_requests(id,user_id,supabase_subject,connection_id,client_operation_id,fingerprint,source_kind,source_task_id,project_id,source_version,operation,instruction,write_request_id)
    VALUES($1,$2,$3,$4,$5,$6,'task',$7,$8,'1:2026-11-07T00:00:00.000001Z','create_document_draft','private',$9)`,
   [crypto.randomUUID(),f.userId,f.subject,f.connectionId,crypto.randomUUID(),"0".repeat(64),source,project,crypto.randomUUID()]),e=>e.code==="42501");
  await f.client.query("ROLLBACK");
 }
});

const ALL = ["tasks:read","resume:read","documents:draft:create","tasks:status:update","bot_requests:read"];
async function tokenFor(f, scopes = ALL, connectionId = f.connectionId) {
  const row = (await f.admin("SELECT client_id, provider_grant_id FROM bot_connections WHERE id=$1",[connectionId])).rows[0];
  return { subject:f.subject, connectionId, clientId:row.client_id, providerGrantId:row.provider_grant_id, issuer:"https://issuer.example", resource:"https://worker.example/mcp", scopes, consentVersion:1, expiresAt:Math.floor(Date.now()/1000)+3600 };
}
const isWrite = code => e => e instanceof BotWriteError && e.code===code;
async function linked(f, tool, args, options = { botRequestsEnabled:true }) {
  const token = await tokenFor(f);
  const outcome = await useBotConnection(f.client, token, [tool==="create_document_draft"?"documents:draft:create":"tasks:status:update"], async (actor, db) => {
    try { return { result: await runBotWrite(db, actor, tool, args, crypto.randomUUID(), new AbortController().signal, undefined, options) }; }
    catch (error) { if (error instanceof BotWriteError) return { error }; throw error; }
  });
  if (outcome.error) throw outcome.error;
  return outcome.result;
}

test("expired pending rows free the same owner's slot inside the create transaction",{skip:!authzDbUrl()},async t=>{
  const f = await fixture(t);
  const firstBody = await f.input();
  const first = await f.create(firstBody);
  await f.admin("UPDATE bot_requests SET expires_at=clock_timestamp()+interval '2 seconds' WHERE id=$1",[first.id]);
  await assert.rejects(f.create(), is("pending_request_exists"));
  assert.equal((await f.admin("SELECT state FROM bot_requests WHERE id=$1",[first.id])).rows[0].state, "pending");
  const other = await f.user("expire_neighbor");
  const otherConnection = crypto.randomUUID();
  await f.admin(`INSERT INTO bot_connections(id,user_id,supabase_subject,client_id,provider_grant_id,scopes,expires_at)
    VALUES($1,$2,$3,'other',$4,ARRAY['bot_requests:read','documents:draft:create'],clock_timestamp()+interval '1 hour')`,
    [otherConnection, other.id, other.subject, crypto.randomUUID()]);
  const otherRequest = crypto.randomUUID();
  await f.admin(`INSERT INTO bot_requests(id,user_id,supabase_subject,connection_id,client_operation_id,fingerprint,source_kind,source_task_id,source_version,operation,instruction,write_request_id,created_at,expires_at)
    VALUES($1,$2,$3,$4,$5,$6,'task',$7,'1:2026-11-07T00:00:00.000001Z','create_document_draft','other',$8,clock_timestamp()-interval '8 days',clock_timestamp()-interval '1 minute')`,
    [otherRequest, other.id, other.subject, otherConnection, crypto.randomUUID(), "ab".repeat(32), f.taskId, crypto.randomUUID()]);
  const secondConnection = crypto.randomUUID();
  await f.admin(`INSERT INTO bot_connections(id,user_id,supabase_subject,client_id,provider_grant_id,scopes,expires_at)
    VALUES($1,$2,$3,'second',$4,$5::text[],clock_timestamp()+interval '1 hour')`,
    [secondConnection, f.userId, f.subject, crypto.randomUUID(), ALL]);
  const live = await f.create(await f.input({ connection_id: secondConnection }));
  await f.admin("UPDATE bot_requests SET created_at=clock_timestamp()-interval '1 minute', expires_at=clock_timestamp() WHERE id=$1",[first.id]);
  const created = await f.create();
  assert.notEqual(created.id, first.id);
  assert.equal((await f.admin("SELECT state FROM bot_requests WHERE id=$1",[first.id])).rows[0].state, "expired");
  assert.equal((await f.admin("SELECT state FROM bot_requests WHERE id=$1",[otherRequest])).rows[0].state, "pending");
  assert.equal((await f.admin("SELECT state FROM bot_requests WHERE id=$1",[live.id])).rows[0].state, "pending");
  await assert.rejects(f.create(await f.input({ connection_id: secondConnection })), is("pending_request_exists"));
  const expires = (await f.admin("SELECT expires_at FROM bot_requests WHERE id=$1",[created.id])).rows[0].expires_at.toISOString();
  assert.equal((await f.create({ ...await f.input(), client_operation_id: (await f.admin("SELECT client_operation_id::text FROM bot_requests WHERE id=$1",[created.id])).rows[0].client_operation_id })).id, created.id);
  assert.equal((await f.admin("SELECT expires_at FROM bot_requests WHERE id=$1",[created.id])).rows[0].expires_at.toISOString(), expires);
  assert.equal((await f.create(firstBody)).id, first.id);
  assert.equal((await f.admin("SELECT state FROM bot_requests WHERE id=$1",[first.id])).rows[0].state, "expired");
  await f.admin("UPDATE bot_requests SET created_at=clock_timestamp()-interval '2 seconds', expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",[created.id]);
  const afterPast = await f.create();
  assert.equal((await f.admin("SELECT state FROM bot_requests WHERE id=$1",[created.id])).rows[0].state, "expired");
  assert.equal(afterPast.state, "pending");
});

test("a stored connection does not gain bot_requests:read from a bot session",{skip:!authzDbUrl()},async t=>{
  const f = await fixture(t);
  const id = crypto.randomUUID();
  const grant = crypto.randomUUID();
  const scopes = ["tasks:read","resume:read","documents:draft:create","tasks:status:update"];
  await f.admin(`INSERT INTO bot_connections(id,user_id,supabase_subject,client_id,provider_grant_id,scopes,expires_at)
    VALUES($1,$2,$3,'legacy',$4,$5::text[],clock_timestamp()+interval '1 hour')`,[id, f.userId, f.subject, grant, scopes]);
  const token = { subject:f.subject, connectionId:id, clientId:"legacy", providerGrantId:grant, issuer:"https://issuer.example", resource:"https://worker.example/mcp", scopes, consentVersion:1, expiresAt:Math.floor(Date.now()/1000)+3600 };
  await useBotConnection(f.client, token, ["tasks:read"], async () => undefined);
  assert.deepEqual((await f.admin("SELECT scopes FROM bot_connections WHERE id=$1",[id])).rows[0].scopes.sort(), [...scopes].sort());
  await assert.rejects(useBotConnection(f.client, { ...token, scopes:[...scopes, "bot_requests:read"] }, [...scopes, "bot_requests:read"], async () => undefined));
  assert.deepEqual((await f.admin("SELECT scopes FROM bot_connections WHERE id=$1",[id])).rows[0].scopes.sort(), [...scopes].sort());
});

test("a live pending request stays private across a subject mismatch and connection revocation", { skip: !authzDbUrl() }, async t => {
  const f = await fixture(t);
  const saved = await f.create(await f.input({ include_source_text: true }));
  const token = await tokenFor(f);
  const read = auth => useBotConnection(f.client, auth, ["bot_requests:read"], (actor, db) =>
    queryBotRequests(db, actor, { view: "pending", limit: 1 }, null));
  assert.deepEqual((await read(token)).items.map(item => item.id), [saved.id]);
  const other = await f.user("list_other");
  await assert.rejects(read({ ...token, subject: other.subject }), { message: "Unauthorized" });
  await revokeBotConnection(f.client, f.session, f.connectionId);
  await assert.rejects(read(token), { message: "Unauthorized" });
  assert.equal((await f.admin("SELECT state FROM bot_requests WHERE id=$1", [saved.id])).rows[0].state, "pending");
});

test("bot reads stay connection-scoped and do not execute or revive an expired request",{skip:!authzDbUrl()},async t=>{
  const f = await fixture(t);
  const saved = await f.create();
  const token = await tokenFor(f);
  const page = await useBotConnection(f.client, token, ["bot_requests:read"], (actor, db) => queryBotRequests(db, actor, botRequestReadSchema.parse({ view:"pending", limit:20 }), null));
  assert.deepEqual(page.items.map(item => item.id), [saved.id]);
  assert.equal(page.items[0].source_snapshot, null);
  assert.equal(page.items[0].source_snapshot_truncated, false);
  assert.equal(page.items[0].source_snapshot_bytes, 0);
  assert.equal(Object.hasOwn(page.items[0], "fingerprint"), false);
  await f.admin("UPDATE bot_requests SET created_at=clock_timestamp()-interval '2 seconds', expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",[saved.id]);
  const hidden = await useBotConnection(f.client, token, ["bot_requests:read"], (actor, db) => queryBotRequests(db, actor, botRequestReadSchema.parse({ view:"pending", limit:20 }), null));
  assert.equal(hidden.items.length, 0);
  assert.equal((await f.admin("SELECT state FROM bot_requests WHERE id=$1",[saved.id])).rows[0].state, "pending");
  assert.equal((await useBotConnection(f.client, token, ["bot_requests:read"], (actor, db) => queryBotRequests(db, actor, botRequestReadSchema.parse({ view:"completed", limit:20 }), null))).items.length, 0);
  const other = crypto.randomUUID();
  await f.admin(`INSERT INTO bot_connections(id,user_id,supabase_subject,client_id,provider_grant_id,scopes,expires_at)
    VALUES($1,$2,$3,'reader',$4,$5::text[],clock_timestamp()+interval '1 hour')`,[other, f.userId, f.subject, crypto.randomUUID(), ALL]);
  const foreign = await tokenFor(f, ALL, other);
  assert.equal((await useBotConnection(f.client, foreign, ["bot_requests:read"], (actor, db) => queryBotRequests(db, actor, botRequestReadSchema.parse({ view:"pending", limit:20 }), null))).items.length, 0);
});

test("linked writes complete the request in the same transaction and do not run when the flag or scope is absent",{skip:!authzDbUrl()},async t=>{
  const f = await fixture(t);
  const saved = await f.create();
  const stored = (await f.admin("SELECT write_request_id::text, project_id::text FROM bot_requests WHERE id=$1",[saved.id])).rows[0];
  const args = { request_id:stored.write_request_id, project_id:stored.project_id, title:"結果の下書き", body:"要約から作成", bot_request_id:saved.id };
  const before = (await f.admin("SELECT count(*)::int AS n FROM documents WHERE user_id=$1",[f.userId])).rows[0].n;
  await assert.rejects(linked(f, "create_document_draft", { ...args, request_id: crypto.randomUUID() }), isWrite("request_id_conflict"));
  assert.equal((await f.admin("SELECT state FROM bot_requests WHERE id=$1", [saved.id])).rows[0].state, "pending");
  assert.equal((await f.admin("SELECT count(*)::int AS n FROM documents WHERE user_id=$1", [f.userId])).rows[0].n, before);
  await f.admin("UPDATE bot_requests SET created_at=clock_timestamp()-interval '2 seconds', expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",[saved.id]);
  await assert.rejects(linked(f, "create_document_draft", args), isWrite("request_expired"));
  assert.equal((await f.admin("SELECT count(*)::int AS n FROM documents WHERE user_id=$1",[f.userId])).rows[0].n, before);
  assert.equal((await f.admin("SELECT state FROM bot_requests WHERE id=$1",[saved.id])).rows[0].state, "pending");
  await f.admin("UPDATE bot_requests SET expires_at=clock_timestamp()+interval '1 day' WHERE id=$1",[saved.id]);
  const token = await tokenFor(f);
  await assert.rejects(useBotConnection(f.client, token, ["documents:draft:create"], (actor, db) => runBotWrite(db, actor, "create_document_draft", args, crypto.randomUUID(), new AbortController().signal)));
  assert.equal((await f.admin("SELECT state, (SELECT count(*) FROM documents d WHERE d.user_id=bot_requests.user_id) AS docs FROM bot_requests WHERE id=$1",[saved.id])).rows[0].state, "pending");
  const narrow = await tokenFor(f, ["documents:draft:create","tasks:read"]);
  await assert.rejects(useBotConnection(f.client, narrow, ["documents:draft:create"], (actor, db) => runBotWrite(db, actor, "create_document_draft", args, crypto.randomUUID(), new AbortController().signal, undefined, { botRequestsEnabled:true })));
  assert.equal((await f.admin("SELECT scopes @> ARRAY['bot_requests:read']::text[] AS granted FROM bot_connections WHERE id=$1",[f.connectionId])).rows[0].granted, true);
  const created = await linked(f, "create_document_draft", args);
  const done = (await f.admin("SELECT state, result_id::text, result_status FROM bot_requests WHERE id=$1",[saved.id])).rows[0];
  assert.equal(done.state, "completed");
  assert.equal(done.result_id, created.id);
  assert.equal((await f.admin("SELECT source_task_id::text FROM documents WHERE id=$1", [created.id])).rows[0].source_task_id, f.taskId);
  assert.equal(done.result_status, "draft");
  assert.equal((await f.admin("SELECT count(*)::int AS n FROM documents WHERE user_id=$1",[f.userId])).rows[0].n, before+1);
  assert.equal((await f.admin("SELECT count(*)::int AS n FROM bot_write_receipts WHERE connection_id=$1",[f.connectionId])).rows[0].n, 1);
  assert.equal((await f.admin("SELECT count(*)::int AS n FROM audit_logs WHERE actor_user_id=$1 AND result='success'",[f.userId])).rows[0].n, 1);
  assert.equal((await linked(f, "create_document_draft", args)).id, created.id);
  assert.equal((await f.admin("SELECT count(*)::int AS n FROM documents WHERE user_id=$1",[f.userId])).rows[0].n, before+1);
  assert.equal((await f.admin("SELECT count(*)::int AS n FROM audit_logs WHERE actor_user_id=$1 AND result='success'",[f.userId])).rows[0].n, 1);
  await assert.rejects(linked(f, "create_document_draft", { ...args, body:"別の本文" }), isWrite("request_id_conflict"));
  assert.equal((await f.admin("SELECT count(*)::int AS n FROM documents WHERE user_id=$1",[f.userId])).rows[0].n, before+1);
  const statusBody = await f.input({ operation:"set_task_status", target_status:"pending" });
  const status = await f.create(statusBody);
  const version = (await f.admin("SELECT source_version, write_request_id::text FROM bot_requests WHERE id=$1",[status.id])).rows[0];
  await assert.rejects(linked(f, "set_task_status", { request_id:version.write_request_id, task_id:f.taskId, expected_version:"1:2000-01-01T00:00:00.000000Z", status:"pending", bot_request_id:status.id }), isWrite("request_id_conflict"));
  assert.equal((await f.admin("SELECT status FROM tasks WHERE id=$1",[f.taskId])).rows[0].status, "in_progress");
  assert.equal((await f.admin("SELECT state FROM bot_requests WHERE id=$1",[status.id])).rows[0].state, "pending");
  const changed = await linked(f, "set_task_status", { request_id:version.write_request_id, task_id:f.taskId, expected_version:version.source_version, status:"pending", bot_request_id:status.id });
  assert.equal(changed.status, "pending");
  const statusThread = await readBrowserBotConversation(f.client, f.session, status.id);
  assert.equal(statusThread.requests[0].result_available, true);
  assert.equal(statusThread.requests[0].result_id, f.taskId);
  assert.equal(statusThread.requests[0].result_text, null);
  assert.equal((await f.admin("SELECT state, result_status FROM bot_requests WHERE id=$1",[status.id])).rows[0].result_status, "pending");
});

test("set_task_status rejects a mismatched write_request_id without changes and completes once on retry", { skip: !authzDbUrl() }, async t => {
  const f = await fixture(t);
  const saved = await f.create(await f.input({ operation: "set_task_status", target_status: "pending" }));
  const page = await useBotConnection(f.client, await tokenFor(f), ["bot_requests:read"], (actor, db) =>
    queryBotRequests(db, actor, botRequestReadSchema.parse({ view: "pending" }), null));
  const request = page.items.find(item => item.id === saved.id);
  assert.ok(request);
  const args = {
    bot_request_id: saved.id, request_id: request.write_request_id,
    task_id: f.taskId, expected_version: request.source_version, status: request.target_status,
  };
  const snapshot = async () => (await f.admin(`
    SELECT t.status, r.state, r.result_status,
      (SELECT count(*)::int FROM task_status_events WHERE task_id=t.id) AS events,
      (SELECT count(*)::int FROM bot_write_receipts WHERE connection_id=r.connection_id) AS receipts
    FROM bot_requests r JOIN tasks t ON t.id=r.source_task_id WHERE r.id=$1`, [saved.id])).rows[0];

  await assert.rejects(linked(f, "set_task_status", { ...args, request_id: crypto.randomUUID() }),
    error => error instanceof LinkedRequestIdMismatch && error.code === "request_id_conflict");
  assert.deepEqual(await snapshot(), { status: "in_progress", state: "pending", result_status: null, events: 0, receipts: 0 });
  assert.equal(await f.version(), request.source_version);

  const changed = await linked(f, "set_task_status", args);
  assert.equal(changed.status, "pending");
  assert.deepEqual(await linked(f, "set_task_status", args), changed);
  assert.deepEqual(await snapshot(), { status: "pending", state: "completed", result_status: "pending", events: 1, receipts: 1 });
});

test("browser cannot complete and bot cannot cancel, expire early, or reopen a terminal request",{skip:!authzDbUrl()},async t=>{
  const f = await fixture(t), saved = await f.create();
  await f.client.query("BEGIN");
  await f.client.query("SELECT set_config('renote.bot_subject',$1,true), set_config('renote.bot_request_actor','browser',true)",[f.subject]);
  await assert.rejects(f.client.query("UPDATE bot_requests SET state='completed', completed_at=clock_timestamp(), result_id=1, result_status='draft', result_version='1:2026-11-07T00:00:00.000001Z' WHERE id=$1",[saved.id]), e=>e.code==="42501");
  await f.client.query("ROLLBACK");
  await f.client.query("BEGIN");
  await f.client.query("SELECT set_config('renote.bot_subject',$1,true), set_config('renote.bot_request_actor','browser',true)",[f.subject]);
  await assert.rejects(f.client.query("UPDATE bot_requests SET state='expired' WHERE id=$1",[saved.id]), e=>e.code==="42501");
  await f.client.query("ROLLBACK");
  await f.client.query("BEGIN");
  await f.client.query("SELECT set_config('renote.bot_subject',$1,true), set_config('renote.bot_request_actor','bot',true), set_config('renote.bot_connection_id',$2,true)",[f.subject, f.connectionId]);
  const completed = await f.client.query("UPDATE bot_requests SET state='completed', completed_at=clock_timestamp(), result_id=1, result_status='draft', result_version='1:2026-11-07T00:00:00.000001Z' WHERE id=$1 RETURNING state",[saved.id]);
  assert.equal(completed.rows[0].state, "completed");
  assert.equal((await f.client.query("UPDATE bot_requests SET state='cancelled', cancelled_at=clock_timestamp(), completed_at=NULL, result_id=NULL, result_status=NULL, result_version=NULL WHERE id=$1 RETURNING id",[saved.id])).rowCount, 0);
  await f.client.query("ROLLBACK");
  await f.admin("CREATE POLICY request_reharden_open ON bot_requests FOR ALL TO renote_prod_workers_writer USING(true) WITH CHECK(true)");
  await f.cancel(saved.id);
  await f.client.query("BEGIN");
  await f.client.query("SELECT set_config('renote.bot_subject',$1,true), set_config('renote.bot_request_actor','browser',true)",[f.subject]);
  assert.equal((await f.client.query("UPDATE bot_requests SET state='pending', cancelled_at=NULL WHERE id=$1 RETURNING id",[saved.id])).rowCount, 0);
  await f.client.query("ROLLBACK");
  await f.admin("DROP POLICY request_reharden_open ON bot_requests");
  const fresh = await f.create();
  await f.admin("UPDATE bot_requests SET created_at=clock_timestamp()-interval '2 seconds', expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",[fresh.id]);
  await f.create();
  assert.equal((await f.admin("SELECT state FROM bot_requests WHERE id=$1",[fresh.id])).rows[0].state, "expired");
  await f.admin("CREATE POLICY request_reharden_open ON bot_requests FOR ALL TO renote_prod_workers_writer USING(true) WITH CHECK(true)");
  await f.client.query("BEGIN");
  await f.client.query("SELECT set_config('renote.bot_subject',$1,true), set_config('renote.bot_request_actor','bot',true), set_config('renote.bot_connection_id',$2,true)",[f.subject, f.connectionId]);
  assert.equal((await f.client.query("UPDATE bot_requests SET state='pending' WHERE id=$1 RETURNING id",[fresh.id])).rowCount, 0);
  await f.client.query("ROLLBACK");
  await f.admin("DROP POLICY request_reharden_open ON bot_requests");
});

test("writer completion grants are required and body, owner, and time columns stay closed",{skip:!authzDbUrl()},async t=>{
  const f = await fixture(t);
  const row = (await f.client.query(`SELECT
    has_column_privilege(current_user,'public.bot_requests','completed_at','UPDATE') AS completed_at,
    has_column_privilege(current_user,'public.bot_requests','result_id','UPDATE') AS result_id,
    has_column_privilege(current_user,'public.bot_requests','result_status','UPDATE') AS result_status,
    has_column_privilege(current_user,'public.bot_requests','result_version','UPDATE') AS result_version,
    has_column_privilege(current_user,'public.bot_requests','instruction','UPDATE') AS instruction,
    has_column_privilege(current_user,'public.bot_requests','source_snapshot','UPDATE') AS source_snapshot,
    has_column_privilege(current_user,'public.bot_requests','user_id','UPDATE') AS user_id,
    has_column_privilege(current_user,'public.bot_requests','created_at','UPDATE') AS created_at
  `)).rows[0];
  for (const column of ["completed_at", "result_id", "result_status", "result_version"]) assert.equal(row[column], true);
  for (const column of ["instruction", "source_snapshot", "user_id", "created_at"]) assert.equal(row[column], false);
});

test("moving a source into a member project hides the request and blocks completion",{skip:!authzDbUrl()},async t=>{
  const f = await fixture(t);
  const saved = await f.create();
  const neighbor = await f.user("member_project");
  const projectB = (await f.admin("INSERT INTO projects (user_id,name,last_activity_at,created_at,updated_at) VALUES ($1,'Shared',clock_timestamp(),clock_timestamp(),clock_timestamp()) RETURNING id::text",[neighbor.id])).rows[0].id;
  await f.admin("INSERT INTO project_memberships (project_id,user_id,created_at,updated_at) VALUES ($1,$2,clock_timestamp(),clock_timestamp())",[projectB, f.userId]);
  await f.admin("UPDATE tasks SET project_id=$1::bigint, updated_at=clock_timestamp() WHERE id=$2::bigint",[projectB, f.taskId]);
  const token = await tokenFor(f);
  const page = await useBotConnection(f.client, token, ["bot_requests:read"], (actor, db) => queryBotRequests(db, actor, botRequestReadSchema.parse({ view:"pending", limit:20 }), null));
  assert.equal(page.items.length, 0);
  assert.equal((await f.admin("SELECT state FROM bot_requests WHERE id=$1",[saved.id])).rows[0].state, "pending");
  const stored = (await f.admin("SELECT write_request_id::text, project_id::text FROM bot_requests WHERE id=$1",[saved.id])).rows[0];
  const before = (await f.admin("SELECT count(*)::int AS n FROM documents WHERE user_id=$1",[f.userId])).rows[0].n;
  await assert.rejects(linked(f, "create_document_draft", { request_id:stored.write_request_id, project_id:stored.project_id, title:"移した後", body:"作られない", bot_request_id:saved.id }), isWrite("request_unavailable"));
  assert.equal((await f.admin("SELECT count(*)::int AS n FROM documents WHERE user_id=$1",[f.userId])).rows[0].n, before);
  await f.client.query("BEGIN");
  await f.client.query("SELECT set_config('renote.bot_subject',$1,true), set_config('renote.bot_request_actor','bot',true), set_config('renote.bot_connection_id',$2,true)",[f.subject, f.connectionId]);
  assert.equal((await f.client.query("UPDATE bot_requests SET state='completed', completed_at=clock_timestamp(), result_id=1, result_status='draft', result_version='1:2026-11-07T00:00:00.000001Z' WHERE id=$1 RETURNING id",[saved.id])).rowCount, 0);
  await f.client.query("ROLLBACK");
});

test("a project draft can be completed from the read result alone",{skip:!authzDbUrl()},async t=>{
  const f = await fixture(t);
  const saved = await f.create(await f.input({ source_kind:"document", source_id:f.documentId }));
  const token = await tokenFor(f, ["bot_requests:read", "documents:draft:create"]);
  const page = await useBotConnection(f.client, token, ["bot_requests:read"], (actor, db) => queryBotRequests(db, actor, botRequestReadSchema.parse({ view:"pending", limit:20 }), null));
  const item = page.items.find((row) => row.id === saved.id);
  assert.equal(item.project_id, f.projectId);
  const created = await useBotConnection(f.client, token, ["documents:draft:create"], (actor, db) => runBotWrite(db, actor, "create_document_draft", {
    request_id: item.write_request_id, project_id: item.project_id, title: "結果の下書き", body: "取得結果だけで保存", bot_request_id: item.id,
  }, crypto.randomUUID(), new AbortController().signal, undefined, { botRequestsEnabled:true }));
  assert.equal(created.status, "draft");
  assert.equal((await f.admin("SELECT state, result_id::text FROM bot_requests WHERE id=$1",[saved.id])).rows[0].state, "completed");
});

test("a bound assignee is readable and completable only by that connection",{skip:!authzDbUrl()},async t=>{
  const f = await fixture(t);
  const otherId = crypto.randomUUID();
  await f.admin(`INSERT INTO bot_connections(id,user_id,supabase_subject,client_id,provider_grant_id,scopes,expires_at)
    VALUES($1,$2,$3,'other',$4,ARRAY['tasks:read','resume:read','documents:draft:create','tasks:status:update','bot_requests:read'],clock_timestamp()+interval '1 hour')`,
    [otherId, f.userId, f.subject, crypto.randomUUID()]);
  await bindAssigneeRoute(f.client, f.session, { slot: "grok", connection_id: f.connectionId });
  await bindAssigneeRoute(f.client, f.session, { slot: "cos", connection_id: otherId });
  await assert.rejects(bindAssigneeRoute(f.client, f.session, { slot: "reno", connection_id: f.connectionId }), is("assignee_conflict"));
  const saved = await createBrowserBotRequest(f.client, f.session, await f.input({ assignee_slot: "grok" }), { assignees: true });
  await assert.rejects(createBrowserBotRequest(f.client, f.session, await f.input({ assignee_slot: "grok", connection_id: otherId }), { assignees: true }), is("assignee_unconfigured"));
  const read = botRequestReadSchema.parse({ view: "pending", limit: 20 });
  const grokToken = await tokenFor(f, ["bot_requests:read"], f.connectionId);
  const cosToken = await tokenFor(f, ["bot_requests:read"], otherId);
  const visible = await useBotConnection(f.client, grokToken, ["bot_requests:read"], (actor, db) => queryBotRequests(db, actor, read, null, { assignees: true }));
  const hidden = await useBotConnection(f.client, cosToken, ["bot_requests:read"], (actor, db) => queryBotRequests(db, actor, read, null, { assignees: true }));
  assert.equal(visible.items.some(item => item.id === saved.id), true);
  assert.equal(hidden.items.some(item => item.id === saved.id), false);
  await f.admin("UPDATE bot_requests SET assignee_slot='cos' WHERE id=$1", [saved.id]);
  const reassigned = await useBotConnection(f.client, grokToken, ["bot_requests:read"], (actor, db) =>
    queryBotRequests(db, actor, read, null, { assignees: true }));
  assert.deepEqual(reassigned.items, []);
  const stored = (await f.admin("SELECT write_request_id::text, project_id::text FROM bot_requests WHERE id=$1", [saved.id])).rows[0];
  const grokWrite = await tokenFor(f, ALL, f.connectionId);
  await assert.rejects(useBotConnection(f.client, grokWrite, ["documents:draft:create"], (actor, db) => runBotWrite(db, actor, "create_document_draft", {
    request_id: stored.write_request_id, project_id: stored.project_id, title: "別担当", body: "作られない", bot_request_id: saved.id,
  }, crypto.randomUUID(), new AbortController().signal, undefined, { botRequestsEnabled: true, assigneesEnabled: true })), isWrite("request_unavailable"));
  assert.equal((await f.admin("SELECT state FROM bot_requests WHERE id=$1", [saved.id])).rows[0].state, "pending");
});

test("an old request stays connection-scoped, and a pending assignee blocks a different connection",{skip:!authzDbUrl()},async t=>{
  const f = await fixture(t);
  const otherId = crypto.randomUUID();
  await f.admin(`INSERT INTO bot_connections(id,user_id,supabase_subject,client_id,provider_grant_id,scopes,expires_at)
    VALUES($1,$2,$3,'other',$4,ARRAY['tasks:read','resume:read','documents:draft:create','tasks:status:update','bot_requests:read'],clock_timestamp()+interval '1 hour')`,
    [otherId, f.userId, f.subject, crypto.randomUUID()]);
  const legacy = await createBrowserBotRequest(f.client, f.session, await f.input(), { assignees: true });
  assert.equal((await f.admin("SELECT assignee_slot FROM bot_requests WHERE id=$1",[legacy.id])).rows[0].assignee_slot, null);
  await cancelBrowserBotRequest(f.client, f.session, legacy.id);
  await bindAssigneeRoute(f.client, f.session, { slot: "grok", connection_id: f.connectionId });
  const saved = await createBrowserBotRequest(f.client, f.session, await f.input({ assignee_slot: "grok" }), { assignees: true });
  await assert.rejects(bindAssigneeRoute(f.client, f.session, { slot: "grok", connection_id: otherId }), is("assignee_pending"));
  assert.deepEqual(await bindAssigneeRoute(f.client, f.session, { slot: "grok", connection_id: f.connectionId }), { slot: "grok", connection_id: f.connectionId });
  await cancelBrowserBotRequest(f.client, f.session, saved.id);
  await f.admin("UPDATE bot_connections SET revoked_at=clock_timestamp() WHERE id=$1",[f.connectionId]);
  const preview = await previewBrowserBotRequest(f.client, f.session, { source_kind: "task", source_id: String(f.taskId) }, { assignees: true });
  const grok = preview.assignees.find(item => item.slot === "grok");
  assert.equal(grok.connection_id, null);
  assert.equal(grok.connection_stale, true);
  await bindAssigneeRoute(f.client, f.session, { slot: "grok", connection_id: otherId });
  assert.equal((await f.admin("SELECT connection_id::text FROM bot_assignee_routes WHERE user_id=$1 AND slot='grok'",[f.userId])).rows[0].connection_id, otherId);
});

test("an expired pending assignee request does not block rebinding",{skip:!authzDbUrl()},async t=>{
  const f = await fixture(t);
  const otherId = crypto.randomUUID();
  await f.admin(`INSERT INTO bot_connections(id,user_id,supabase_subject,client_id,provider_grant_id,scopes,expires_at)
    VALUES($1,$2,$3,'replacement',$4,ARRAY['bot_requests:read','documents:draft:create'],clock_timestamp()+interval '1 hour')`,
    [otherId, f.userId, f.subject, crypto.randomUUID()]);
  await bindAssigneeRoute(f.client, f.session, { slot: "grok", connection_id: f.connectionId });
  const saved = await createBrowserBotRequest(f.client, f.session, await f.input({ assignee_slot: "grok" }), { assignees: true });
  await assert.rejects(bindAssigneeRoute(f.client, f.session, { slot: "grok", connection_id: otherId }), is("assignee_pending"));
  await f.admin("UPDATE bot_requests SET created_at=clock_timestamp()-interval '2 seconds', expires_at=clock_timestamp()-interval '1 second' WHERE id=$1", [saved.id]);
  await bindAssigneeRoute(f.client, f.session, { slot: "grok", connection_id: otherId });
  assert.equal((await f.admin("SELECT connection_id::text FROM bot_assignee_routes WHERE user_id=$1 AND slot='grok'", [f.userId])).rows[0].connection_id, otherId);
});

test("assignee isolation survives SQL reapplication and generic RLS policies",{skip:!authzDbUrl()},async t=>{
  // Establish shared roles, then keep global RLS changes out of parallel fixtures.
  await fixture(t);
  const control = new Pool({ connectionString: authzDbUrl() });
  const database = `assignee_rls_${crypto.randomUUID().replaceAll('-', '')}`;
  await control.query(`CREATE DATABASE ${database}`);
  const isolatedUrl = new URL(authzDbUrl());
  isolatedUrl.pathname = `/${database}`;
  const pool = new Pool({ connectionString: isolatedUrl.href });
  const admin = await pool.connect();
  const worker = await pool.connect();
  t.after(async () => {
    // Wait for server-side disconnects; a forced DROP can race pool.end().
    await Promise.all([admin.end(), worker.end()]);
    admin.release(true); worker.release(true); await pool.end();
    try { await control.query(`DROP DATABASE ${database}`); } finally { await control.end(); }
  });
  await admin.query(authzSchemaSql() + setup
    + file('create-bot-connections-production.sql') + file('create-bot-writes-production.sql')
    + file('create-bot-requests-production.sql') + file('create-bot-request-wakeups-production.sql') + file('prune-bot-requests-production.sql'));
  await admin.query(file('rls-auto-enable-new-tables.sql'));
  const assigneeSql = file('add-bot-assignee-routes-production.sql');
  for (const [state, command] of [['O','ENABLE'],['A','ENABLE ALWAYS'],['R','ENABLE REPLICA'],['D','DISABLE']]) {
    await admin.query(`ALTER EVENT TRIGGER renote_rls_on_create_table ${command}`);
    await admin.query(assigneeSql);
    assert.equal((await admin.query("SELECT evtenabled FROM pg_event_trigger WHERE evtname='renote_rls_on_create_table'")).rows[0].evtenabled, state);
  }
  await admin.query('DROP EVENT TRIGGER renote_rls_on_create_table');
  await admin.query(assigneeSql);
  await admin.query(assigneeSql);
  async function asActor(actor, subject, connectionId, sql, args = []) {
    await worker.query('BEGIN');
    try {
      await worker.query("SELECT set_config('renote.bot_request_actor',$1,true),set_config('renote.bot_subject',$2,true),set_config('renote.bot_connection_id',$3,true)", [actor ?? '', subject ?? '', connectionId ?? '']);
      return await worker.query(sql, args);
    } finally { await worker.query('ROLLBACK'); }
  }
  for (const role of ['renote_workers_writer', 'renote_prod_workers_writer']) {
    if (role === 'renote_prod_workers_writer') await admin.query(file('enable-rls-production.sql'));
    else await admin.query(`CREATE POLICY generic_assignee_all ON bot_assignee_routes FOR ALL TO ${role} USING(true) WITH CHECK(true)`);
    const userId = await seedUser(admin, 'assignee_owner');
    const foreignId = await seedUser(admin, 'assignee_foreign');
    const subject = (await admin.query('SELECT supabase_id::text FROM users WHERE id=$1', [userId])).rows[0].supabase_id;
    const foreignSubject = (await admin.query('SELECT supabase_id::text FROM users WHERE id=$1', [foreignId])).rows[0].supabase_id;
    async function connection({ user = userId, owner = subject, scopes = ['bot_requests:read','documents:draft:create'], expired = false, revoked = false } = {}) {
      const id = crypto.randomUUID();
      await admin.query(`INSERT INTO bot_connections(id,user_id,supabase_subject,client_id,provider_grant_id,scopes,authorized_at,expires_at,revoked_at)
        VALUES($1,$2,$3,'rls',$4,$5,clock_timestamp()-interval '2 hours',clock_timestamp()+($6::int * interval '1 hour'),CASE WHEN $7 THEN clock_timestamp() END)`,
        [id, user, owner, crypto.randomUUID(), scopes, expired ? -1 : 1, revoked]);
      return id;
    }
    const current = await connection(), replacement = await connection();
    const foreign = await connection({ user: foreignId, owner: foreignSubject });
    const invalid = [foreign, await connection({ expired: true }), await connection({ revoked: true }),
      await connection({ scopes: ['documents:draft:create'] }), await connection({ scopes: ['bot_requests:read'] })];
    await admin.query("INSERT INTO bot_assignee_routes(user_id,slot,connection_id) VALUES($1,'grok',$2)", [userId, current]);
    await worker.query(`SET ROLE ${role}`);
    const select = "SELECT connection_id FROM bot_assignee_routes WHERE user_id=$1 AND slot='grok'";
    const update = "UPDATE bot_assignee_routes SET connection_id=$2 WHERE user_id=$1 AND slot='grok' RETURNING connection_id";
    const insert = "INSERT INTO bot_assignee_routes(user_id,slot,connection_id) VALUES($1,'reno',$2)";
    assert.equal((await asActor('browser', subject, null, select, [userId])).rowCount, 1);
    assert.equal((await asActor('bot', subject, current, select, [userId])).rowCount, 1);
    for (const context of [[null,subject,null],['unknown',subject,null],['browser',null,null],['browser',foreignSubject,null],['bot',subject,replacement]]) {
      assert.equal((await asActor(...context, select, [userId])).rowCount, 0);
      assert.equal((await asActor(...context, update, [userId,replacement])).rowCount, 0);
    }
    assert.equal((await asActor('bot',subject,current,update,[userId,replacement])).rowCount, 0);
    await assert.rejects(asActor('bot',subject,current,insert,[userId,replacement]), e => e.code === '42501');
    await assert.rejects(asActor('browser',subject,null,insert,[foreignId,replacement]), e => e.code === '42501');
    for (const id of invalid) {
      await assert.rejects(asActor('browser',subject,null,insert,[userId,id]), e => e.code === '42501');
      await assert.rejects(asActor('browser',subject,null,update,[userId,id]), e => e.code === '42501');
    }
    await admin.query('UPDATE bot_connections SET revoked_at=clock_timestamp() WHERE id=$1', [current]);
    assert.equal((await asActor('browser',subject,null,select,[userId])).rowCount, 1);
    assert.equal((await asActor('browser',subject,null,update,[userId,replacement])).rowCount, 1);
    assert.equal((await admin.query("SELECT has_table_privilege($1,'public.bot_assignee_routes','DELETE') AS allowed", [role])).rows[0].allowed, false);
    // Even an accidental broad grant must not turn the route into a delete API.
    await admin.query(`GRANT DELETE ON bot_assignee_routes TO ${role}`);
    assert.equal((await asActor('browser',subject,null,"DELETE FROM bot_assignee_routes WHERE user_id=$1 RETURNING slot",[userId])).rowCount, 0);
    await worker.query('RESET ROLE');
  }
});

test("a pending request on another item reports only that item's path",{skip:!authzDbUrl()},async t=>{
  const f = await fixture(t);
  await f.create(await f.input());
  await assert.rejects(
    f.create(await f.input({ source_kind: "document", source_id: f.documentId })),
    error => error instanceof BotRequestError && error.code === "pending_request_exists" && error.sourceHref === `/tasks/${f.taskId}`,
  );
});

test("listing expires only that owner's past-due pending rows and keeps them",{skip:!authzDbUrl()},async t=>{
  const f = await fixture(t);
  const saved = await f.create(await f.input());
  await f.admin("UPDATE bot_requests SET created_at=clock_timestamp()-interval '2 seconds', expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",[saved.id]);
  const other = await f.user("expiry_neighbor");
  const otherConnection = crypto.randomUUID();
  await f.admin(`INSERT INTO bot_connections(id,user_id,supabase_subject,client_id,provider_grant_id,scopes,expires_at)
    VALUES($1,$2,$3,'other',$4,ARRAY['bot_requests:read','documents:draft:create'],clock_timestamp()+interval '1 hour')`,
    [otherConnection, other.id, other.subject, crypto.randomUUID()]);
  const otherRequest = crypto.randomUUID();
  await f.admin(`INSERT INTO bot_requests(id,user_id,supabase_subject,connection_id,client_operation_id,fingerprint,source_kind,source_task_id,source_version,operation,instruction,write_request_id,created_at,expires_at)
    VALUES($1,$2,$3,$4,$5,$6,'task',$7,'1:2026-11-07T00:00:00.000001Z','create_document_draft','neighbor',$8,clock_timestamp()-interval '8 days',clock_timestamp()-interval '1 minute')`,
    [otherRequest, other.id, other.subject, otherConnection, crypto.randomUUID(), "ab".repeat(32), f.taskId, crypto.randomUUID()]);
  const secondConnection = crypto.randomUUID();
  await f.admin(`INSERT INTO bot_connections(id,user_id,supabase_subject,client_id,provider_grant_id,scopes,expires_at)
    VALUES($1,$2,$3,'second',$4,$5::text[],clock_timestamp()+interval '1 hour')`,
    [secondConnection, f.userId, f.subject, crypto.randomUUID(), ALL]);
  const live = await f.create(await f.input({ connection_id: secondConnection }));
  const before = (await f.admin("SELECT count(*)::int AS n FROM bot_requests")).rows[0].n;
  const page = await listBrowserBotRequests(f.client, f.session, { source_kind: "task", source_id: String(f.taskId) });
  assert.deepEqual(page.requests.map(row => row.id).sort(), [saved.id, live.id].sort());
  assert.equal(page.requests.find(row => row.id === saved.id).state, "expired");
  assert.equal(page.requests.find(row => row.id === live.id).state, "pending");
  const stored = (await f.admin("SELECT id::text, state, connection_id::text, instruction FROM bot_requests WHERE id IN ($1,$2,$3)", [saved.id, live.id, otherRequest])).rows;
  const byId = Object.fromEntries(stored.map(row => [row.id, row]));
  assert.equal(byId[saved.id].state, "expired");
  assert.equal(byId[saved.id].connection_id, f.connectionId);
  assert.equal(byId[saved.id].instruction, "安全な下書きを作る");
  assert.equal(byId[live.id].state, "pending");
  assert.equal(byId[live.id].connection_id, secondConnection);
  assert.equal(byId[otherRequest].state, "pending");
  assert.equal((await f.admin("SELECT count(*)::int AS n FROM bot_requests")).rows[0].n, before);
  const expiredView = await useBotConnection(f.client, await tokenFor(f), ["bot_requests:read"], (actor, db) => queryBotRequests(db, actor, botRequestReadSchema.parse({ view: "pending", limit: 20 }), null));
  assert.equal(expiredView.items.some(item => item.id === saved.id), false);
  const liveView = await useBotConnection(f.client, await tokenFor(f, ALL, secondConnection), ["bot_requests:read"], (actor, db) => queryBotRequests(db, actor, botRequestReadSchema.parse({ view: "pending", limit: 20 }), null));
  assert.deepEqual(liveView.items.map(item => item.id), [live.id]);
  await assert.rejects(f.cancel(saved.id), is("request_not_pending"));
});

test("task history and conversations hide a moved, closed or protected result without dropping its request", {skip:!authzDbUrl()}, async t => {
  const f = await fixture(t);
  const root = await f.create();
  await f.admin("UPDATE documents SET source_task_id=$1,title='題名',excerpt='本文' WHERE id=$2", [f.taskId,f.documentId]);
  await f.admin(`UPDATE bot_requests SET state='completed',completed_at=clock_timestamp(),result_id=$2,
    result_status='draft',result_version='1:stamp' WHERE id=$1`, [root.id,f.documentId]);
  const destination = (await f.admin(`INSERT INTO projects(user_id,name,last_activity_at,created_at,updated_at)
    VALUES ($1,'移動先',now(),now(),now()) RETURNING id::text`, [f.userId])).rows[0].id;
  const check = async (visible, title = "題名", excerpt = "本文") => {
    const source = {source_kind:"task", source_id:f.taskId};
    const listing = await listBrowserBotRequests(f.client, f.session, source, true);
    const conversation = await readBrowserBotConversation(f.client, f.session, root.id);
    for (const page of [listing, await f.list(), conversation]) {
      assert.deepEqual(page.requests.map(r => [r.id,r.result_id]), [[root.id,visible ? f.documentId : null]]);
    }
    const [reply] = conversation.requests;
    assert.equal(reply.result_available, visible);
    assert.equal(reply.result_title, visible ? title : null);
    assert.equal(reply.result_text, visible ? excerpt : null);
    assert.ok(!reply.result_text_truncated);
  };
  await check(true);
  await f.admin("UPDATE documents SET project_id=$1,title='移動先の題名',excerpt='移動先の本文' WHERE id=$2", [destination,f.documentId]);
  await check(false);
  const moveTask = project => f.admin("UPDATE tasks SET project_id=$1 WHERE id=$2", [project,f.taskId]);
  await moveTask(destination);
  await check(true, "移動先の題名", "移動先の本文");
  await moveTask(f.projectId);
  await check(false);
  await moveTask(null);
  await check(false);
  await f.admin("UPDATE documents SET project_id=NULL WHERE id=$1", [f.documentId]);
  await check(true, "移動先の題名", "移動先の本文");
  await f.admin("UPDATE documents SET closed_at=now() WHERE id=$1", [f.documentId]);
  await check(false);
  await f.admin("UPDATE documents SET closed_at=NULL,protection_enabled=true,excerpt='',excerpt_ciphertext='SECRET',protection_key_version=1,protected_at=now() WHERE id=$1", [f.documentId]);
  await check(false);
});

test("latest task draft follows completion order beyond the first 50 requests and rechecks access", {skip:!authzDbUrl()}, async t => {
  const f = await fixture(t);
  const otherConnection = crypto.randomUUID();
  await f.admin(`INSERT INTO bot_connections(id,user_id,supabase_subject,client_id,provider_grant_id,scopes,expires_at)
    VALUES($1,$2,$3,'second',$4,$5::text[],clock_timestamp()+interval '1 hour')`,
    [otherConnection, f.userId, f.subject, crypto.randomUUID(), ALL]);
  const first = await f.create();
  const second = await f.create(await f.input({ connection_id: otherConnection }));
  await f.admin("UPDATE documents SET source_task_id=$1 WHERE id=$2", [f.taskId, f.documentId]);
  const earlier = (await f.admin(`INSERT INTO documents(user_id,project_id,source_task_id,title,document_type,generated_at,created_at,updated_at)
    VALUES($1,$2,$3,'早く完了した稿','draft',now(),now(),now()) RETURNING id::text`, [f.userId, f.projectId, f.taskId])).rows[0].id;
  await f.admin(`UPDATE bot_requests SET state='completed', result_status='draft', result_version='1:stamp',
      created_at=now()-CASE WHEN id=$1 THEN interval '5 minutes' ELSE interval '4 minutes' END,
      completed_at=now()-CASE WHEN id=$1 THEN interval '2 minutes' ELSE interval '3 minutes' END,
      result_id=CASE WHEN id=$1 THEN $3::bigint ELSE $4::bigint END WHERE id IN ($1,$2)`,
    [first.id, second.id, f.documentId, earlier]);
  const source = { source_kind: "task", source_id: f.taskId };
  const history = () => listBrowserBotRequests(f.client, f.session, source, true);
  const page = await history();
  assert.deepEqual(page.requests.map(row => row.id), [second.id, first.id]);
  assert.equal(page.latest_draft_id, f.documentId);
  const otherProject = (await f.admin(`INSERT INTO projects(user_id,name,last_activity_at,created_at,updated_at)
    VALUES ($1,'移動先',now(),now(),now()) RETURNING id::text`, [f.userId])).rows[0].id;
  const moveDraft = project => f.admin("UPDATE documents SET project_id=$1 WHERE id=$2", [project,f.documentId]);
  const moveTask = project => f.admin("UPDATE tasks SET project_id=$1 WHERE id=$2", [project,f.taskId]);
  await moveDraft(otherProject);
  assert.equal((await history()).latest_draft_id, earlier);
  await moveDraft(f.projectId);
  await moveTask(otherProject);
  assert.equal((await history()).latest_draft_id, null);
  await moveDraft(otherProject);
  assert.equal((await history()).latest_draft_id, f.documentId);
  await moveDraft(null);
  assert.equal((await history()).latest_draft_id, null);
  await moveTask(null);
  assert.equal((await history()).latest_draft_id, f.documentId);
  await moveTask(f.projectId);
  assert.equal((await history()).latest_draft_id, earlier);
  await moveDraft(f.projectId);
  await f.admin(`INSERT INTO bot_requests(id,user_id,supabase_subject,connection_id,client_operation_id,fingerprint,source_kind,source_task_id,
      project_id,source_version,operation,instruction,write_request_id,state,created_at,cancelled_at)
    SELECT gen_random_uuid(),$1,$2,$3,gen_random_uuid(),repeat('a',64),'task',$4,$5,'1:stamp','create_document_draft','取消',
      gen_random_uuid(),'cancelled',now()-interval '1 minute',now() FROM generate_series(1,50)`,
    [f.userId, f.subject, f.connectionId, f.taskId, f.projectId]);
  const full = await history();
  assert.equal(full.truncated, true);
  assert.equal(full.requests.length, 50);
  assert.ok(full.requests.every(row => row.state === "cancelled"));
  assert.equal(full.latest_draft_id, f.documentId);
  const other = await f.user("draft_neighbor");
  assert.equal((await listBrowserBotRequests(f.client, { ...f.session, subject: other.subject }, source)).latest_draft_id, null);
  await f.admin("UPDATE documents SET protection_enabled=true,excerpt='',excerpt_ciphertext='SECRET',protection_key_version=1,protected_at=now() WHERE id=$1", [f.documentId]);
  assert.equal((await history()).latest_draft_id, earlier);
  await f.admin("UPDATE documents SET closed_at=now() WHERE id=$1", [earlier]);
  assert.equal((await history()).latest_draft_id, null);
  await f.admin("UPDATE documents SET closed_at=NULL,publication_status='published',published_at=now() WHERE id=$1", [earlier]);
  assert.equal((await history()).latest_draft_id, null);
  await f.admin("UPDATE documents SET publication_status='draft',published_at=NULL,source_task_id=NULL WHERE id=$1", [earlier]);
  assert.equal((await history()).latest_draft_id, null);
});

test("source history returns only that owner's rows for the requested item",{skip:!authzDbUrl()},async t=>{
  const f = await fixture(t);
  const saved = await f.create(await f.input());
  await f.cancel(saved.id);
  const document = await f.create(await f.input({ source_kind: "document", source_id: f.documentId }));
  const tasks = await listBrowserBotRequests(f.client, f.session, { source_kind: "task", source_id: String(f.taskId) });
  const documents = await listBrowserBotRequests(f.client, f.session, { source_kind: "document", source_id: String(f.documentId) });
  assert.deepEqual(tasks.requests.map(row => row.id), [saved.id]);
  assert.deepEqual(documents.requests.map(row => row.id), [document.id]);
  const before = (await f.admin("SELECT count(*)::int AS n FROM bot_requests")).rows[0].n;
  const other = await f.user("source_other");
  const foreign = await listBrowserBotRequests(f.client, { ...f.session, subject: other.subject }, { source_kind: "task", source_id: String(f.taskId) });
  assert.equal(foreign.requests.length, 0);
  assert.equal((await f.admin("SELECT count(*)::int AS n FROM bot_requests")).rows[0].n, before);
  assert.equal((await f.admin("SELECT state FROM bot_requests WHERE id=$1",[saved.id])).rows[0].state, "cancelled");
});

test("a maximum quoted request still fits one MCP result",{skip:!authzDbUrl()},async t=>{
  const f = await fixture(t);
  await f.admin("UPDATE documents SET title='Doc', excerpt=$1, updated_at=clock_timestamp() WHERE id=$2::bigint",["\"".repeat(16379), f.documentId]);
  const saved = await f.create(await f.input({ source_kind:"document", source_id:f.documentId, include_source_text:true, instruction:"\"".repeat(4096) }));
  assert.equal((await f.admin("SELECT octet_length(source_snapshot) AS n FROM bot_requests WHERE id=$1",[saved.id])).rows[0].n, 16384);
  const token = await tokenFor(f, ["bot_requests:read"]);
  const env = {
    MCP_ENABLED:"true", MCP_READ_ENABLED:"true", MCP_BOT_REQUESTS_ENABLED:"true",
    MCP_CURSOR_SECRET: crypto.randomUUID()+crypto.randomUUID(),
    MCP_PUBLIC_ORIGIN:"https://worker.example", BOT_OAUTH_ISSUER:"https://issuer.example",
    MCP_RATE_IP:{ async limit(){ return { success:true }; } },
    MCP_RATE_READ:{ async limit(){ return { success:true }; } },
    BOT_AUTH:{ async verifyAccessToken(){ return token; } },
  };
  const response = await handleBotMcp(new Request("https://worker.example/mcp", {
    method:"POST",
    headers:{ authorization:"Bearer opaque-fixture", "content-type":"application/json", accept:"application/json, text/event-stream", "MCP-Protocol-Version":"2026-07-28", "Mcp-Method":"tools/call", "Mcp-Name":"list_bot_requests" },
    body: JSON.stringify({ jsonrpc:"2.0", id:1, method:"tools/call", params:{ name:"list_bot_requests", arguments:{ view:"pending", limit:1 }, _meta:{ "io.modelcontextprotocol/protocolVersion":"2026-07-28", "io.modelcontextprotocol/clientInfo":{ name:"read-fixture", version:"1" }, "io.modelcontextprotocol/clientCapabilities":{} } } }),
  }), env, (_env, verified, required, callback) => useBotConnection(f.client, verified, required, callback));
  const text = await response.text();
  assert.equal(response.status, 200, text.slice(0, 180));
  assert.ok(new TextEncoder().encode(text).length <= 64 * 1024);
  const item = JSON.parse(JSON.parse(text).result.content[0].text).items[0];
  assert.equal(item.id, saved.id);
  assert.equal(item.instruction, "\"".repeat(4096));
  assert.equal(item.source_snapshot_truncated, true);
  assert.equal(item.source_snapshot_bytes, 16384);
  const stored = (await f.admin("SELECT source_snapshot FROM bot_requests WHERE id=$1",[saved.id])).rows[0].source_snapshot;
  assert.equal(stored.startsWith(item.source_snapshot ?? ""), true);
  assert.ok((item.source_snapshot ?? "").length < stored.length);
});

test("a pilot wake is only a start, and another owner cannot see it",{skip:!authzDbUrl()},async t=>{
  const f = await fixture(t);
  const saved = await f.create();
  const key = "pilot-key-not-logged";
  const env = {
    BOT_REQUESTS_WEBHOOK_ENABLED: "true",
    BOT_REQUESTS_WEBHOOK_URL: "https://routine.example/hook",
    BOT_REQUESTS_WEBHOOK_ORIGIN: "https://routine.example",
    BOT_REQUESTS_WEBHOOK_PATH: "/hook",
    BOT_REQUESTS_WEBHOOK_KEY: key,
    BOT_REQUESTS_PILOT_SUBJECT: f.subject,
    BOT_REQUESTS_PILOT_CONNECTION_ID: f.connectionId,
  };
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), body: init.body, redirect: init.redirect, authorization: init.headers.authorization });
    return new Response("secret response", { status: 200 });
  };
  assert.equal(await notifySavedBotRequest(f.client, f.session, env, saved.id, "initial", fetchImpl, async () => ["8.8.8.8"]), "accepted");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body, BOT_REQUEST_WAKE_BODY);
  assert.equal(calls[0].body.includes("下書き"), false);
  assert.equal(calls[0].redirect, "manual");
  assert.equal(calls[0].authorization, `Bearer ${key}`);
  assert.equal((await f.admin("SELECT state FROM bot_requests WHERE id=$1",[saved.id])).rows[0].state, "pending");
  assert.equal(await notifySavedBotRequest(f.client, f.session, env, saved.id, "initial", fetchImpl), "skipped");
  assert.equal(calls.length, 1);
  let fetched = false;
  assert.equal(await notifySavedBotRequest(f.client, f.session, { ...env, BOT_REQUESTS_WEBHOOK_URL: "https://127.0.0.1/hook" }, saved.id, "retry", async () => { fetched = true; return new Response(null, { status: 200 }); }), "unconfigured");
  assert.equal(fetched, false);
  const other = await f.user("wake_other");
  await f.client.query("BEGIN");
  await f.client.query("SELECT set_config('renote.bot_request_actor','browser',true), set_config('renote.bot_subject',$1,true)", [other.subject]);
  assert.equal((await f.client.query("SELECT state FROM bot_request_wakeups")).rows.length, 0);
  await f.client.query("ROLLBACK");
});

function wakeConfig(f) {
  return {
    BOT_REQUESTS_WEBHOOK_ENABLED: "true",
    BOT_REQUESTS_WEBHOOK_URL: "https://routine.example/hook",
    BOT_REQUESTS_WEBHOOK_ORIGIN: "https://routine.example",
    BOT_REQUESTS_WEBHOOK_PATH: "/hook",
    BOT_REQUESTS_WEBHOOK_KEY: "pilot-key-not-logged",
    BOT_REQUESTS_PILOT_SUBJECT: f.subject,
    BOT_REQUESTS_PILOT_CONNECTION_ID: f.connectionId,
  };
}

test("a deferred task wake returns after commit and records the outcome on a fresh writer", { skip: !authzDbUrl(), timeout: 15000 }, async t => {
  const f = await fixture(t);
  const secret = crypto.randomUUID() + crypto.randomUUID();
  const env = {
    ...wakeConfig(f), HYPERDRIVE_WRITER: { connectionString: authzDbUrl() },
    SUPABASE_URL: "https://fixture.supabase.co", SUPABASE_JWT_SECRET: secret,
    FRONTEND_URLS: "https://app.example", BOT_REQUESTS_UI_ENABLED: "true",
    MCP_ENABLED: "true", BOT_OAUTH_ENABLED: "true", OAUTH_KV: {}, BOT_OAUTH_STATE: {},
    BOT_OAUTH_RATE: { limit: async () => ({ success: true }) },
  };
  const token = await new SignJWT({ role: "authenticated" }).setProtectedHeader({ alg: "HS256" })
    .setSubject(f.subject).setIssuer(env.SUPABASE_URL + "/auth/v1").setAudience("authenticated")
    .setExpirationTime("5m").sign(new TextEncoder().encode(secret));
  const input = await f.input();
  const pids = [];
  const db = (config, run) => withBotManagementDb(config, async client => {
    await client.query(`SET ROLE ${f.role}`);
    pids.push((await client.query("SELECT pg_backend_pid() AS pid")).rows[0].pid);
    return run(client);
  });
  t.mock.method(globalThis, "fetch", async () => Response.json({ Status: 0, Answer: [{ type: 1, data: "8.8.8.8" }] }));
  const jobs = [], delivery = Promise.withResolvers();
  let sends = 0;
  const send = async () => { sends++; return delivery.promise; };
  const save = async () => {
    const request = new Request("https://api.example/api/v1/bot/requests", {
      method: "POST", headers: { authorization: `Bearer ${token}`, origin: env.FRONTEND_URLS, "content-type": "application/json" },
      body: JSON.stringify(input),
    });
    const response = await handleBotRequests(request, env, send, db, { waitUntil(job) { jobs.push(job); } });
    assert.equal(response.status, 200);
    return response.json();
  };
  try {
    const result = await save();
    assert.equal(result.wake, "reserved");
    assert.equal(pids.length, 1);
    const [row] = (await f.list()).requests;
    assert.equal(row.id, result.request.id);
    assert.equal(row.wake_state, "reserved");
    assert.equal((await save()).replayed, true);
    assert.equal(jobs.length, 1);
  } finally {
    delivery.resolve(new Response(null, { status: 200 }));
    await Promise.all(jobs);
  }
  assert.equal(sends, 1);
  assert.equal(pids.length, 3);
  assert.notEqual(pids[0], pids[2]);
  assert.deepEqual((await f.list()).requests.map(r => [r.state, r.wake_state]), [["pending", "accepted"]]);
});

test("a late background wake cannot settle a newer manual retry", { skip: !authzDbUrl() }, async t => {
  const f = await fixture(t);
  const saved = await f.create();
  const env = wakeConfig(f);
  const lookup = async () => ["8.8.8.8"];
  const jobs = [], first = Promise.withResolvers();
  const background = { ctx: { waitUntil(job) { jobs.push(job); } }, db: (_, run) => run(f.client) };
  const notify = (attempt, send, context) => notifySavedBotRequest(f.client, f.session, env, saved.id, attempt, send, lookup, context);
  assert.equal(await notify("initial", () => first.promise, background), "reserved");
  await f.admin("UPDATE bot_request_wakeups SET updated_at=clock_timestamp()-interval '16 seconds' WHERE request_id=$1", [saved.id]);
  let whileRetrying;
  const retry = await notify("retry", async () => {
    first.resolve(new Response(null, { status: 200 }));
    await Promise.all(jobs);
    whileRetrying = (await f.list()).requests[0].wake_state;
    return new Response(null, { status: 302 });
  });
  assert.equal(whileRetrying, "reserved");
  assert.equal(retry, "rejected");
  assert.equal((await f.list()).requests[0].wake_state, "rejected");
});

test("a reserved wake is not accepted, and only an explicit retry sends a stale one",{skip:!authzDbUrl()},async t=>{
  const f = await fixture(t);
  const saved = await f.create();
  const env = wakeConfig(f);
  await f.admin(`INSERT INTO bot_request_wakeups (request_id,user_id,supabase_subject,connection_id,state) VALUES ($1,$2,$3,$4,'reserved')`, [saved.id, f.userId, f.subject, f.connectionId]);
  let fetched = 0;
  const fetchImpl = async () => { fetched += 1; return new Response(null, { status: 200 }); };
  assert.equal(await notifySavedBotRequest(f.client, f.session, env, saved.id, "initial", fetchImpl), "reserved");
  await f.admin(`UPDATE bot_request_wakeups SET updated_at=clock_timestamp()-interval '1 minute' WHERE request_id=$1`, [saved.id]);
  assert.equal(await notifySavedBotRequest(f.client, f.session, env, saved.id, "initial", fetchImpl), "unknown");
  assert.equal((await f.list()).requests[0].wake_state, "unknown");
  assert.equal(fetched, 0);
  assert.equal((await f.admin("SELECT state FROM bot_request_wakeups WHERE request_id=$1", [saved.id])).rows[0].state, "reserved");
  assert.equal(await notifySavedBotRequest(f.client, f.session, env, saved.id, "retry", fetchImpl, async () => ["8.8.8.8"]), "accepted");
  assert.equal(fetched, 1);
  assert.equal(await notifySavedBotRequest(f.client, f.session, env, saved.id, "initial", fetchImpl), "skipped");
  assert.equal(fetched, 1);
  assert.equal((await f.admin("SELECT state FROM bot_requests WHERE id=$1", [saved.id])).rows[0].state, "pending");
});

test("readiness verification returns only true booleans after bootstrap",{skip:!authzDbUrl()},async t=>{
 const f=await fixture(t);
 const {rows:[row]}=await f.admin(file("verify-bot-requests-production.sql"));
 assert.equal(Object.keys(row).length,10);
 assert.equal(row.retention_ready,true);
 assert.ok(Object.values(row).every(v=>v===true));
});

test("retention removes finished and long-expired pending bodies across owners and connections",{skip:!authzDbUrl()},async t=>{
  const f=await fixture(t);
  const ownerB=await f.user("retention_other");
  await f.client.query("RESET ROLE");
  const projectB=await seedProject(f.client,ownerB.id,"Retention B");
  const taskB=await seedTask(f.client,ownerB.id,{projectId:projectB});
  await f.client.query(`SET ROLE ${f.role}`);
  const cutoff=(await f.admin("SELECT clock_timestamp()-interval '30 days' AS t")).rows[0].t;
  const dueBefore=(await f.admin(`SELECT count(*)::int AS n FROM bot_requests
    WHERE (state='completed' AND completed_at<$1) OR (state='cancelled' AND cancelled_at<$1) OR (state IN ('pending','expired') AND expires_at<$1)`,[cutoff])).rows[0].n;
  const wakeBefore=(await f.admin(`SELECT count(*)::int AS n FROM bot_request_wakeups w
    WHERE NOT EXISTS (SELECT 1 FROM bot_requests live WHERE live.id=w.request_id AND live.state='pending' AND live.expires_at >= $1)
      AND (w.updated_at<$1 OR EXISTS (SELECT 1 FROM bot_requests due WHERE due.id=w.request_id
        AND ((due.state='completed' AND due.completed_at<$1) OR (due.state='cancelled' AND due.cancelled_at<$1) OR (due.state IN ('pending','expired') AND due.expires_at<$1))))`,[cutoff])).rows[0].n;
  const connect=async(userId,subject)=>{
    const id=crypto.randomUUID();
    await f.admin(`INSERT INTO bot_connections(id,user_id,supabase_subject,client_id,provider_grant_id,scopes,expires_at)
      VALUES($1,$2,$3,'retention',$4,ARRAY['tasks:read','bot_requests:read'],clock_timestamp()+interval '1 hour')`,
      [id,userId,subject,crypto.randomUUID()]);
    return id;
  };
  const a1=await connect(f.userId,f.subject);
  const a2=await connect(f.userId,f.subject);
  const b1=await connect(ownerB.id,ownerB.subject);
  const put=async(row)=>{
    const id=crypto.randomUUID();
    await f.admin(`INSERT INTO bot_requests(
        id,user_id,supabase_subject,connection_id,client_operation_id,fingerprint,
        source_kind,source_task_id,project_id,source_version,operation,instruction,source_snapshot,
        write_request_id,state,created_at,expires_at,cancelled_at,completed_at,result_id,result_status,result_version)
      VALUES($1,$2::bigint,$3::uuid,$4::uuid,gen_random_uuid(),$5,
        'task',$6::bigint,$7::bigint,'v1','create_document_draft',$8,$9,
        gen_random_uuid(),$10,
        $11::timestamptz+$12::text::interval,
        $11::timestamptz+$13::text::interval,
        CASE WHEN $14::text IS NULL THEN NULL ELSE $11::timestamptz+$14::text::interval END,
        CASE WHEN $15::text IS NULL THEN NULL ELSE $11::timestamptz+$15::text::interval END,
        $16::bigint,$17,$18)`,
      [id,row.userId,row.subject,row.connectionId,"ab".repeat(32),row.taskId,row.projectId,
        row.instruction,`snapshot:${row.instruction}`,row.state,cutoff,
        row.created,row.expires,row.cancelled??null,row.completed??null,
        row.resultId??null,row.resultStatus??null,row.resultVersion??null]);
    return id;
  };
  const wake=async(requestId,userId,subject,connectionId,updated,state="reserved")=>{
    await f.admin(`INSERT INTO bot_request_wakeups(request_id,user_id,supabase_subject,connection_id,state,updated_at)
      VALUES($1,$2::bigint,$3::uuid,$4::uuid,$5,$6::timestamptz+$7::text::interval)`,
      [requestId,userId,subject,connectionId,state,cutoff,updated]);
  };
  const done={resultId:1,resultStatus:"draft",resultVersion:"1"};
  const rows={
    oldCompleted:await put({userId:f.userId,subject:f.subject,connectionId:a1,taskId:f.taskId,projectId:f.projectId,instruction:"body-a1-old-completed",state:"completed",created:"-40 days",expires:"-33 days",completed:"-1 minute",...done}),
    oldCancelled:await put({userId:f.userId,subject:f.subject,connectionId:a1,taskId:f.taskId,projectId:f.projectId,instruction:"body-a1-old-cancelled",state:"cancelled",created:"-40 days",expires:"-33 days",cancelled:"-1 minute"}),
    oldExpired:await put({userId:f.userId,subject:f.subject,connectionId:a1,taskId:f.taskId,projectId:f.projectId,instruction:"body-a1-old-expired",state:"expired",created:"-40 days",expires:"-1 minute"}),
    recentA2:await put({userId:f.userId,subject:f.subject,connectionId:a2,taskId:f.taskId,projectId:f.projectId,instruction:"body-a2-recent",state:"completed",created:"-1 day",expires:"6 days",completed:"1 minute",...done}),
    boundary:await put({userId:f.userId,subject:f.subject,connectionId:a2,taskId:f.taskId,projectId:f.projectId,instruction:"body-a2-boundary",state:"completed",created:"-2 days",expires:"5 days",completed:"0 minutes",...done}),
    pending:await put({userId:f.userId,subject:f.subject,connectionId:a1,taskId:f.taskId,projectId:f.projectId,instruction:"body-a1-pending",state:"pending",created:"-40 days",expires:"-1 day"}),
    oldB:await put({userId:ownerB.id,subject:ownerB.subject,connectionId:b1,taskId:taskB,projectId:projectB,instruction:"body-b-old-completed",state:"completed",created:"-40 days",expires:"-33 days",completed:"-1 minute",...done}),
    recentB:await put({userId:ownerB.id,subject:ownerB.subject,connectionId:b1,taskId:taskB,projectId:projectB,instruction:"body-b-recent",state:"completed",created:"-1 day",expires:"6 days",completed:"1 minute",...done}),
    notDueB:await put({userId:ownerB.id,subject:ownerB.subject,connectionId:b1,taskId:taskB,projectId:projectB,instruction:"body-b-not-due",state:"expired",created:"-10 days",expires:"1 minute"}),
  };
  await wake(rows.oldCompleted,f.userId,f.subject,a1,"-1 minute");
  await wake(rows.oldCancelled,f.userId,f.subject,a1,"1 minute","accepted");
  await wake(rows.recentA2,f.userId,f.subject,a2,"-1 day");
  await wake(rows.pending,f.userId,f.subject,a1,"-40 days");
  await wake(rows.oldB,ownerB.id,ownerB.subject,b1,"-1 minute");
  await wake(rows.recentB,ownerB.id,ownerB.subject,b1,"0 minutes");
  const ids=Object.values(rows);
  const first=await f.client.query("SELECT deleted_requests::int AS deleted_requests, deleted_wakeups::int AS deleted_wakeups FROM public.prune_bot_requests($1::timestamptz)",[cutoff]);
  assert.equal(first.rows[0].deleted_requests,dueBefore+5);
  assert.equal(first.rows[0].deleted_wakeups,wakeBefore+5);
  const left=await f.admin(`SELECT id::text,user_id::text,connection_id::text,state,instruction,source_snapshot,result_id::text
    FROM bot_requests WHERE id=ANY($1::uuid[]) ORDER BY instruction`,[ids]);
  assert.deepEqual(left.rows.map(row=>row.instruction),[
    "body-a2-boundary","body-a2-recent","body-b-not-due","body-b-recent",
  ]);
  const by=Object.fromEntries(left.rows.map(row=>[row.instruction,row]));
  assert.equal(by["body-a2-recent"].connection_id,a2);
  assert.equal(by["body-a2-recent"].source_snapshot,"snapshot:body-a2-recent");
  assert.equal(by["body-a2-recent"].result_id,"1");
  assert.equal(by["body-a2-boundary"].connection_id,a2);
  assert.equal(by["body-a2-boundary"].result_id,"1");
  assert.equal(by["body-b-recent"].user_id,ownerB.id);
  assert.equal(by["body-b-recent"].connection_id,b1);
  assert.equal(by["body-b-recent"].result_id,"1");
  assert.equal(by["body-b-not-due"].user_id,ownerB.id);
  assert.equal(by["body-b-not-due"].connection_id,b1);
  const wakes=await f.admin("SELECT request_id::text FROM bot_request_wakeups WHERE request_id=ANY($1::uuid[])",[ids]);
  assert.deepEqual(wakes.rows.map(row=>row.request_id),[rows.recentB]);
  await f.client.query("SET ROLE renote_workers_writer");
  const second=await f.client.query("SELECT deleted_requests::int AS deleted_requests, deleted_wakeups::int AS deleted_wakeups FROM public.prune_bot_requests($1::timestamptz)",[cutoff]);
  assert.deepEqual(second.rows[0],{deleted_requests:0,deleted_wakeups:0});
  await f.client.query(`SET ROLE ${f.role}`);
  await assert.rejects(f.client.query("DELETE FROM bot_requests WHERE id=$1",[rows.recentB]),e=>e.code==="42501");
  await f.client.query("RESET ROLE");
  await f.client.query("SET ROLE anon");
  await assert.rejects(f.client.query("SELECT deleted_requests FROM public.prune_bot_requests($1::timestamptz)",[cutoff]),e=>e.code==="42501");
  const still=await f.admin("SELECT instruction FROM bot_requests WHERE id=ANY($1::uuid[]) ORDER BY instruction",[ids]);
  assert.deepEqual(still.rows.map(row=>row.instruction),[
    "body-a2-boundary","body-a2-recent","body-b-not-due","body-b-recent",
  ]);
});

for (const role of ["renote_workers_writer", "renote_prod_workers_writer"]) {
  test(`${role}: retention rejects recent, future and infinite cutoffs without deleting rows`, { skip: !authzDbUrl() }, async t => {
    const f = await fixture(t, role);
    const saved = await f.create();
    await f.cancel(saved.id);
    await f.admin(`INSERT INTO bot_request_wakeups(request_id,user_id,supabase_subject,connection_id,state)
      VALUES($1,$2,$3,$4,'accepted')`, [saved.id, f.userId, f.subject, f.connectionId]);
    const prune = cutoff => f.client.query("SELECT * FROM public.prune_bot_requests($1::timestamptz)", [cutoff]);
    for (const cutoff of [new Date(Date.now() - 29 * 86400000), new Date(Date.now() + 86400000), "infinity"]) {
      await assert.rejects(prune(cutoff), error => error.code === "22023");
      assert.equal((await f.admin("SELECT state FROM bot_requests WHERE id=$1", [saved.id])).rows[0].state, "cancelled");
      assert.equal((await f.admin("SELECT state FROM bot_request_wakeups WHERE request_id=$1", [saved.id])).rows[0].state, "accepted");
    }
    await assert.rejects(prune(null), error => error.code === "22004");
    await assert.doesNotReject(f.client.query("SELECT * FROM public.prune_bot_requests(clock_timestamp()-interval '30 days')"));
    await assert.doesNotReject(prune(new Date(Date.now() - 31 * 86400000)));
  });

  test(`${role}: retention cleans abandoned pending requests without a later browser create`, { skip: !authzDbUrl() }, async t => {
    const f = await fixture(t, role);
    const ids = [];
    for (let index = 0; index < 4; index += 1) {
      const connectionId = crypto.randomUUID();
      await f.admin(`INSERT INTO bot_connections(id,user_id,supabase_subject,client_id,provider_grant_id,scopes,expires_at)
        VALUES($1,$2,$3,'retention',$4,ARRAY['bot_requests:read','documents:draft:create'],clock_timestamp()+interval '1 hour')`,
        [connectionId, f.userId, f.subject, crypto.randomUUID()]);
      ids.push({ id: (await f.create(await f.input({ connection_id: connectionId }))).id, connectionId });
    }
    const cutoff = (await f.admin("SELECT clock_timestamp()-interval '30 days' AS t")).rows[0].t;
    const deadlines = ["-1 second", "0 seconds", "1 second", "31 days"];
    // Age every row only after all browser creates. No later owner action expires them.
    for (let index = 0; index < ids.length; index += 1) {
      const { id, connectionId } = ids[index];
      await f.admin(`UPDATE bot_requests SET created_at=$2::timestamptz-interval '7 days',expires_at=$2::timestamptz+$3::interval WHERE id=$1`, [id, cutoff, deadlines[index]]);
      await f.admin(`INSERT INTO bot_request_wakeups(request_id,user_id,supabase_subject,connection_id,state,updated_at)
        VALUES($1,$2,$3,$4,'reserved',$5::timestamptz-interval '1 day')`, [id, f.userId, f.subject, connectionId, cutoff]);
    }
    const allIds = ids.map(row => row.id);
    assert.equal((await f.admin("SELECT count(*)::int AS n FROM bot_requests WHERE id=ANY($1::uuid[]) AND state='pending'", [allIds])).rows[0].n, 4);
    const pruned = (await f.client.query("SELECT * FROM public.prune_bot_requests($1::timestamptz)", [cutoff])).rows[0];
    assert.ok(Number(pruned.deleted_requests) >= 1);
    assert.ok(Number(pruned.deleted_wakeups) >= 1);
    const left = (await f.admin("SELECT id::text,state,instruction FROM bot_requests WHERE id=ANY($1::uuid[])", [allIds])).rows;
    assert.deepEqual(left.map(row => row.id).sort(), allIds.slice(1).sort());
    assert.ok(left.every(row => row.state === "pending" && row.instruction === "安全な下書きを作る"));
    const wakes = (await f.admin("SELECT request_id::text FROM bot_request_wakeups WHERE request_id=ANY($1::uuid[])", [allIds])).rows;
    assert.deepEqual(wakes.map(row => row.request_id).sort(), allIds.slice(1).sort());
    assert.deepEqual((await f.client.query("SELECT deleted_requests::int,deleted_wakeups::int FROM public.prune_bot_requests($1::timestamptz)", [cutoff])).rows[0], { deleted_requests: 0, deleted_wakeups: 0 });
  });
}

const MUSE_SENDER_SCOPES = [...ALL, 'documents:read', 'bot_requests:create'];
async function museSenderFixture(t, role) {
  const f=await fixture(t,role);
  await f.admin(file('add-muse-mcp-production.sql'));
  await f.admin('UPDATE bot_connections SET scopes=$2::text[] WHERE id=$1',[f.connectionId,MUSE_SENDER_SCOPES]);
  const muse=crypto.randomUUID();
  await f.admin(`INSERT INTO bot_connections(id,user_id,supabase_subject,client_id,provider_grant_id,scopes,expires_at,client_name)
    VALUES($1,$2,$3,'muse-fixture',$4,$5::text[],clock_timestamp()+interval '1 hour','Muse')`,[muse,f.userId,f.subject,crypto.randomUUID(),ALL]);
  const sender=await tokenFor(f,MUSE_SENDER_SCOPES);
  const receiver=await tokenFor(f,ALL,muse);
  const request=await f.input({assignee_slot:'muse'});delete request.connection_id;
  const send=raw=>useBotConnection(f.client,sender,sender.scopes,(actor,db)=>createMcpBotRequest(db,actor,raw),{exclusive:true});
  const read=async(token,direction,view='completed')=>useBotConnection(f.client,token,token.scopes,(actor,db)=>queryBotRequests(db,actor,{view,direction,limit:20},null,{assignees:true,delegation:true}));
  return {...f,muse,sender,receiver,request,send,read};
}
for(const role of ['renote_workers_writer','renote_prod_workers_writer']){
  test(`${role}: Muse request -> linked draft -> sender result and cross-connection Document read`,{skip:!authzDbUrl()},async t=>{
    const f=await museSenderFixture(t,role);
    // A self-declared display name is not a binding.
    await assert.rejects(f.send(f.request),is('assignee_unconfigured'));
    await bindAssigneeRoute(f.client,f.session,{slot:'muse',connection_id:f.muse},{muse:true});
    const saved=await f.send(f.request);
    assert.equal(saved.state,'pending');assert.equal((await f.send(f.request)).id,saved.id);
    assert.equal((await f.read(f.sender,'received','pending')).items.length,0);
    assert.equal((await f.read(f.sender,'sent')).items.length,0);
    const pending=(await f.read(f.receiver,'received','pending')).items;
    assert.equal(pending.length,1);assert.equal(pending[0].id,saved.id);
    const peer=crypto.randomUUID();
    await f.admin(`INSERT INTO bot_connections(id,user_id,supabase_subject,client_id,provider_grant_id,scopes,expires_at)
      VALUES($1,$2,$3,'peer',$4,$5::text[],clock_timestamp()+interval '1 hour')`,[peer,f.userId,f.subject,crypto.randomUUID(),MUSE_SENDER_SCOPES]);
    const peerToken=await tokenFor(f,MUSE_SENDER_SCOPES,peer);
    assert.equal((await f.read(peerToken,'received','pending')).items.length,0);
    await assert.rejects(useBotConnection(f.client,peerToken,peerToken.scopes,(actor,db)=>createMcpBotRequest(db,actor,f.request),{exclusive:true}),is('request_id_conflict'));
    await assert.rejects(useBotConnection(f.client,f.sender,f.sender.scopes,(_actor,db)=>db.query(
      "UPDATE bot_requests SET state='completed',completed_at=clock_timestamp(),result_id=$2,result_status='draft',result_version='forged' WHERE id=$1",[saved.id,f.documentId])));
    const args={request_id:pending[0].write_request_id,project_id:pending[0].project_id,title:'Muse result fixture',body:'Research body fixture',bot_request_id:saved.id};
    const write=()=>useBotConnection(f.client,f.receiver,f.receiver.scopes,(actor,db)=>runBotWrite(db,actor,'create_document_draft',args,crypto.randomUUID(),new AbortController().signal,undefined,{botRequestsEnabled:true,assigneesEnabled:true}));
    const document=await write();assert.equal((await write()).id,document.id);
    await f.admin(ddl);await f.admin(ddl);
    assert.equal((await write()).id,document.id);
    assert.equal((await f.read(f.receiver,'received','pending')).items.length,0);
    const completed=(await f.read(f.sender,'sent')).items;
    assert.equal(completed.length,1);assert.equal(completed[0].result_id,document.id);assert.equal(completed[0].result_status,'draft');
    assert.equal((await f.read(peerToken,'sent')).items.length,0);
    const body=await useBotConnection(f.client,f.sender,f.sender.scopes,(actor,db)=>queryBotDocument(db,actor,{id:document.id}));
    assert.equal(body.body,args.body);
    const page=await useBotConnection(f.client,f.sender,f.sender.scopes,(actor,db)=>queryBotDocuments(db,actor,documentListSchema.parse({})));
    assert.ok(page.items.some(row=>row.id===document.id));assert.ok(page.items.every(row=>!('body' in row)&&!('excerpt' in row)));
    assert.equal((await f.admin("SELECT count(*)::int AS n FROM bot_write_receipts WHERE connection_id=$1",[f.muse])).rows[0].n,1);
    assert.equal((await f.admin("SELECT count(*)::int AS n FROM audit_logs WHERE actor_user_id=$1 AND result='success'",[f.userId])).rows[0].n,1);
    // A later owner rebind must not hide the sender's own completed result.
    await bindAssigneeRoute(f.client,f.session,{slot:'muse',connection_id:peer},{muse:true});
    assert.equal((await f.read(f.sender,'sent')).items[0].result_id,document.id);
    const other=await f.user('muse_other');const foreign=crypto.randomUUID();
    await f.admin(`INSERT INTO bot_connections(id,user_id,supabase_subject,client_id,provider_grant_id,scopes,expires_at)
      VALUES($1,$2,$3,'foreign',$4,ARRAY['documents:read'],clock_timestamp()+interval '1 hour')`,[foreign,other.id,other.subject,crypto.randomUUID()]);
    const foreignToken={...(await tokenFor(f,['documents:read'],foreign)),subject:other.subject};
    await assert.rejects(useBotConnection(f.client,foreignToken,foreignToken.scopes,(actor,db)=>queryBotDocument(db,actor,{id:document.id})),e=>e.code==='target_unavailable');
    await assert.rejects(useBotConnection(f.client,f.sender,f.sender.scopes,(actor,db)=>queryBotDocument(db,actor,{id:'9223372036854775807'})),e=>e.code==='target_unavailable');
  });

  test(`${role}: expired browser pending cannot block a new Muse request; helper is narrow and writer-only`,{skip:!authzDbUrl()},async t=>{
    const f=await museSenderFixture(t,role);
    await bindAssigneeRoute(f.client,f.session,{slot:'muse',connection_id:f.muse},{muse:true});
    const old=await createBrowserBotRequest(f.client,f.session,await f.input({connection_id:f.muse,assignee_slot:'muse'}),{assignees:true,muse:true});
    await f.admin("UPDATE bot_requests SET created_at=statement_timestamp()-interval '8 days',expires_at=statement_timestamp()-interval '2 days' WHERE id=$1",[old.id]);
    await assert.rejects(useBotConnection(f.client,f.receiver,f.receiver.scopes,(_actor,db)=>db.query('SELECT public.prepare_bot_request_creation()')),e=>e.code==='42501');
    assert.equal((await f.admin('SELECT state FROM bot_requests WHERE id=$1',[old.id])).rows[0].state,'pending');
    const saved=await f.send(f.request);
    assert.equal(saved.state,'pending');
    assert.equal((await f.admin('SELECT state FROM bot_requests WHERE id=$1',[old.id])).rows[0].state,'expired');
    for(const denied of ['anon','authenticated','service_role','workers_reader','renote_prod_workers_reader'])
      assert.equal((await f.admin("SELECT has_function_privilege($1,'public.prepare_bot_request_creation()','EXECUTE') AS allowed",[denied])).rows[0].allowed,false,denied);
    const grants=(await f.admin("SELECT has_column_privilege($1,'public.bot_requests','requester_connection_id','INSERT') AS can_insert,has_column_privilege($1,'public.bot_requests','requester_connection_id','UPDATE') AS can_update",[role])).rows[0];
    assert.equal(grants.can_insert,true);assert.equal(grants.can_update,false);
    const fn=(await f.admin("SELECT prosecdef,proconfig,pronargs FROM pg_proc WHERE oid='public.prepare_bot_request_creation()'::regprocedure")).rows[0];
    assert.equal(fn.prosecdef,true);assert.ok(fn.proconfig.includes('search_path=pg_catalog'));assert.equal(fn.pronargs,0);
    await f.admin(file('add-muse-mcp-production.sql'));
    const readiness=(await f.admin(file('verify-muse-mcp-production.sql'))).rows[0];
    assert.ok(Object.values(readiness).every(value=>value===true),JSON.stringify(readiness));
    assert.equal((await f.read(f.receiver,'received','pending')).items.length,1);
    const exposure=file('ci/security-exposure-check.sql').split('-- Muse exchange is optional')[1].split("SELECT 'security exposure check passed'")[0];
    await f.admin('-- Muse exchange is optional'+exposure);
    await f.admin('GRANT EXECUTE ON FUNCTION public.prepare_bot_request_creation() TO PUBLIC');
    await assert.rejects(f.admin('-- Muse exchange is optional'+exposure));
    await f.admin(file('add-muse-mcp-production.sql'));

  });
}

for(const role of ['renote_workers_writer','renote_prod_workers_writer']){
  test(`${role}: creator cap counts invisible recipients and expiry touches only the owner's due pending`,{skip:!authzDbUrl()},async t=>{
    const f=await museSenderFixture(t,role);const other=await fixture(t,role);
    await bindAssigneeRoute(f.client,f.session,{slot:'muse',connection_id:f.muse},{muse:true});
    const terminal=await createBrowserBotRequest(f.client,f.session,await f.input({connection_id:f.muse,assignee_slot:'muse'}),{assignees:true,muse:true});
    await f.cancel(terminal.id);
    const foreign=await other.create();
    await other.admin("UPDATE bot_requests SET created_at=statement_timestamp()-interval '8 days',expires_at=statement_timestamp()-interval '2 days' WHERE id=$1",[foreign.id]);
    const connections=(await f.admin(`INSERT INTO bot_connections(id,user_id,supabase_subject,client_id,provider_grant_id,scopes,expires_at)
      SELECT gen_random_uuid(),$1,$2,'cap-fixture',gen_random_uuid()::text,$3::text[],clock_timestamp()+interval '1 day' FROM generate_series(1,100) RETURNING id::text`,[f.userId,f.subject,ALL])).rows.map(row=>row.id);
    await f.admin(`INSERT INTO bot_requests(id,user_id,supabase_subject,connection_id,client_operation_id,fingerprint,source_kind,source_task_id,project_id,source_version,operation,instruction,write_request_id)
      SELECT gen_random_uuid(),$1,$2,c,gen_random_uuid(),repeat('a',64),'task',$4,$5,$6,'create_document_draft','cap fixture',gen_random_uuid() FROM unnest($3::uuid[]) AS c`,[f.userId,f.subject,connections,f.taskId,f.projectId,f.request.expected_source_version]);
    await assert.rejects(f.send(f.request),is('request_limit'));
    await f.admin("UPDATE bot_requests SET created_at=statement_timestamp()-interval '8 days',expires_at=statement_timestamp()-interval '2 days' WHERE user_id=$1 AND connection_id=$2",[f.userId,connections[0]]);
    const saved=await f.send(f.request);assert.equal(saved.state,'pending');
    assert.equal((await f.admin("SELECT count(*)::int AS n FROM bot_requests WHERE user_id=$1 AND state='pending'",[f.userId])).rows[0].n,100);
    assert.equal((await f.admin('SELECT state FROM bot_requests WHERE id=$1',[terminal.id])).rows[0].state,'cancelled');
    assert.equal((await other.admin('SELECT state FROM bot_requests WHERE id=$1',[foreign.id])).rows[0].state,'pending');
    await f.admin(`CREATE POLICY muse_fixture_open_${role} ON bot_requests FOR ALL TO ${role} USING(true) WITH CHECK(true)`);
    try {
      for(const state of ['cancelled','expired','completed'])
        await assert.rejects(useBotConnection(f.client,f.sender,f.sender.scopes,(_actor,db)=>db.query(`UPDATE bot_requests SET state=$2,cancelled_at=CASE WHEN $2='cancelled' THEN clock_timestamp() END WHERE id=$1`,[saved.id,state])));
      assert.equal((await f.admin('SELECT state FROM bot_requests WHERE id=$1',[saved.id])).rows[0].state,'pending');
    } finally {await f.admin(`DROP POLICY muse_fixture_open_${role} ON bot_requests`);}
  });
}

test('Muse readiness rejects a helper owner that cannot bypass RLS and a FORCE RLS table', {skip:!authzDbUrl()},async t=>{
  const f=await museSenderFixture(t,'renote_prod_workers_writer');
  const owner=(await f.admin("SELECT pg_get_userbyid(proowner) AS owner FROM pg_proc WHERE oid='public.prepare_bot_request_creation()'::regprocedure")).rows[0].owner;
  const restore=()=>f.admin(`ALTER FUNCTION public.prepare_bot_request_creation() OWNER TO "${owner.replaceAll('"','""')}"`);
  const readiness=async()=>(await f.admin(file('verify-muse-mcp-production.sql'))).rows[0];
  await f.admin("DO $$ BEGIN IF to_regrole('muse_helper_owner_fixture') IS NULL THEN CREATE ROLE muse_helper_owner_fixture NOLOGIN NOSUPERUSER NOBYPASSRLS; END IF; END $$; GRANT USAGE ON SCHEMA public TO muse_helper_owner_fixture");
  try{
    await f.admin('ALTER FUNCTION public.prepare_bot_request_creation() OWNER TO muse_helper_owner_fixture');
    assert.equal(Object.values(await readiness()).every(value=>value===true),false);
    const exposure=file('ci/security-exposure-check.sql').split('-- Muse exchange is optional')[1].split("SELECT 'security exposure check passed'")[0];
    await assert.rejects(f.admin('-- Muse exchange is optional'+exposure));
    await assert.rejects(useBotConnection(f.client,f.sender,f.sender.scopes,(_actor,db)=>db.query('SELECT public.prepare_bot_request_creation()'),{exclusive:true}),e=>e.code==='42501');
    await restore();
    await f.admin('ALTER TABLE public.bot_requests FORCE ROW LEVEL SECURITY');
    assert.equal(Object.values(await readiness()).every(value=>value===true),false);
    await assert.rejects(f.admin('-- Muse exchange is optional'+exposure));
    await assert.rejects(useBotConnection(f.client,f.sender,f.sender.scopes,(_actor,db)=>db.query('SELECT public.prepare_bot_request_creation()'),{exclusive:true}),e=>e.code==='42501');
  }finally{
    await restore();await f.admin('ALTER TABLE public.bot_requests NO FORCE ROW LEVEL SECURITY');
  }
  assert.equal((await readiness()).helper_owner_ready,true);
});

for(const role of ['renote_workers_writer','renote_prod_workers_writer']){
  test(`${role}: a Bot cannot attach a private Document; a browser can explicitly attach it`,{skip:!authzDbUrl()},async t=>{
    const f=await museSenderFixture(t,role);
    await bindAssigneeRoute(f.client,f.session,{slot:'muse',connection_id:f.muse},{muse:true});
    const marker='private-body-fixture-not-implicitly-delivered';
    await f.admin('UPDATE documents SET excerpt=$2 WHERE id=$1',[f.documentId,marker]);
    const request={...f.request,source_kind:'document',source_id:f.documentId,expected_source_version:await f.version('document',f.documentId)};
    await assert.rejects(f.send({...request,include_source_text:true}),e=>e.name==='ZodError');
    await assert.rejects(f.send({...request,include_task_body:true}),e=>e.name==='ZodError');
    await assert.rejects(useBotConnection(f.client,f.sender,f.sender.scopes,(_actor,db)=>db.query(
      `INSERT INTO bot_requests(id,user_id,supabase_subject,connection_id,client_operation_id,fingerprint,source_kind,source_document_id,project_id,source_version,operation,instruction,source_snapshot,write_request_id,assignee_slot,requester_connection_id)
       VALUES($1,$2,$3,$4,$5,repeat('a',64),'document',$6,$7,$8,'create_document_draft','fixture',$9,$10,'muse',$11)`,
      [crypto.randomUUID(),f.userId,f.subject,f.muse,crypto.randomUUID(),f.documentId,f.projectId,request.expected_source_version,marker,crypto.randomUUID(),f.connectionId]),{exclusive:true}),e=>['42501','23514'].includes(e.code));
    const saved=await f.send(request);
    const pending=(await f.read(f.receiver,'received','pending')).items;
    assert.equal(pending[0].source_snapshot,null);assert.doesNotMatch(JSON.stringify(pending),new RegExp(marker));
    assert.equal((await f.list()).requests.find(item=>item.id===saved.id).created_by_bot,true);
    await assert.rejects(useBotConnection(f.client,f.receiver,f.receiver.scopes,(actor,db)=>queryBotDocument(db,actor,{id:f.documentId})));
    await f.cancel(saved.id);
    const manual=await createBrowserBotRequest(f.client,f.session,await f.input({connection_id:f.muse,assignee_slot:'muse',source_kind:'document',source_id:f.documentId,include_source_text:true}),{assignees:true,muse:true});
    assert.match((await f.read(f.receiver,'received','pending')).items[0].source_snapshot,new RegExp(marker));
    assert.equal((await f.list()).requests.find(item=>item.id===manual.id).created_by_bot,false);
  });

  test(`${role}: a create grant uses a shared account lock for reads and exclusive only when selected`,{skip:!authzDbUrl()},async t=>{
    const f=await museSenderFixture(t,role);const peer=await f.pool.connect();
    try {
      for(const exclusive of [undefined,true]){
        await useBotConnection(f.client,f.sender,f.sender.scopes,async()=>{
          await peer.query('BEGIN');
          try{
            const held=await peer.query('SELECT pg_try_advisory_xact_lock_shared(hashtext($1::text)) AS acquired',[`account:${f.subject}`]);
            assert.equal(held.rows[0].acquired,exclusive!==true);
          }finally{await peer.query('ROLLBACK');}
        },exclusive===undefined?undefined:{exclusive});
      }
    }finally{peer.release();}
  });
}


test("settings choices are source-independent and isolated to the browser owner", { skip: !authzDbUrl() }, async t => {
  const f = await fixture(t);
  await bindAssigneeRoute(f.client, f.session, { slot: "muse", connection_id: f.connectionId }, { muse: true });
  const choices = await listBrowserBotAssignees(f.client, f.session, { muse: true });
  assert.equal(choices.assignees.find(a => a.slot === "muse").connection_id, f.connectionId);
  assert.ok(choices.connections.some(c => c.id === f.connectionId));
  await f.client.query("RESET ROLE");
  const otherId = await seedUser(f.client, "settings_other");
  await f.client.query("SET ROLE renote_prod_workers_writer");
  const other = await f.admin("SELECT supabase_id::text FROM users WHERE id=$1", [otherId]);
  const hidden = await listBrowserBotAssignees(f.client, { ...f.session, subject: other.rows[0].supabase_id }, { muse: true });
  assert.equal(hidden.connections.length, 0);
  assert.ok(hidden.assignees.every(a => a.connection_id === null));
});


test("conversation deadlines, replies, redaction and immutable metadata use real owner RLS", {skip:!authzDbUrl()}, async t=>{
 const f=await fixture(t),due=new Date(Date.now()+3600000).toISOString();
 const raw=await f.input({request_mode:"deadline",due_at:due});
 const create=body=>createBrowserBotRequest(f.client,f.session,body,{conversations:true,canNotify:()=>true});
 const root=await create(raw);
 assert.equal(root.conversation_id,root.id);
 assert.equal(root.request_mode,"deadline");
 assert.equal(new Date(root.due_at).toISOString(),due);
 assert.equal((await create(raw)).id,root.id);
 await f.admin("UPDATE documents SET excerpt='返信の本文' WHERE id=$1",[f.documentId]);
 await f.admin("UPDATE bot_requests SET state='completed',completed_at=clock_timestamp(),result_id=$2,result_status='draft',result_version='1:2026-11-25T00:00:00.000000Z' WHERE id=$1",[root.id,f.documentId]);
 const follow=await create(await f.input({request_mode:"immediate",reply_to_request_id:root.id,instruction:"続けて調べて"}));
 assert.equal(follow.conversation_id,root.id);
 assert.equal(follow.reply_to_request_id,root.id);
 const page=await readBrowserBotConversation(f.client,f.session,root.id);
 assert.deepEqual(page.requests.map(r=>r.id),[root.id,follow.id]);
 assert.equal(page.requests[0].result_text,"返信の本文");
 assert.equal(page.requests[1].instruction,"続けて調べて");
 const other=await f.user("convother");
 await assert.rejects(readBrowserBotConversation(f.client,{...f.session,subject:other.subject},root.id),is("reply_unavailable"));
 await assert.rejects(f.admin("UPDATE bot_requests SET due_at=due_at+interval '1 hour' WHERE id=$1",[root.id]),e=>e.code==="42501");
 const token=await tokenFor(f);
 const bot=await useBotConnection(f.client,token,["bot_requests:read"],(actor,db)=>queryBotRequests(db,actor,{view:"pending",limit:10},null,{conversations:true}));
 assert.equal(bot.items[0].conversation_id,root.id);
 assert.equal(bot.items[0].reply_to_request_id,root.id);
 assert.equal(bot.items[0].reply_to_result_id,f.documentId);
 assert.doesNotMatch(JSON.stringify(bot),/返信の本文/);
});

test("invalid deadlines and missing immediate notification create no request", {skip:!authzDbUrl()}, async t=>{
 const f=await fixture(t);
 for(const due of [new Date(Date.now()-60000).toISOString(),new Date(Date.now()+60000).toISOString(),new Date(Date.now()+8*86400000).toISOString()])
  await assert.rejects(createBrowserBotRequest(f.client,f.session,await f.input({request_mode:"deadline",due_at:due}),{conversations:true}),is("invalid_deadline"));
 await assert.rejects(createBrowserBotRequest(f.client,f.session,await f.input({request_mode:"immediate"}),{conversations:true}),is("notification_unavailable"));
 assert.equal((await f.list()).requests.length,0);
});

test("a completed request cannot be replied to for another source or connection", {skip:!authzDbUrl()}, async t=>{
 const f=await fixture(t);
 const root=await createBrowserBotRequest(f.client,f.session,await f.input({request_mode:"immediate"}),{conversations:true,canNotify:()=>true});
 await f.admin("UPDATE bot_requests SET state='completed',completed_at=clock_timestamp(),result_id=$2,result_status='draft',result_version='1:2026-11-25T00:00:00.000000Z' WHERE id=$1",[root.id,f.documentId]);
 const create=body=>createBrowserBotRequest(f.client,f.session,body,{conversations:true,canNotify:()=>true});
 await assert.rejects(create(await f.input({source_kind:"document",source_id:f.documentId,request_mode:"immediate",reply_to_request_id:root.id})),is("reply_unavailable"));
 const connection=crypto.randomUUID();
 await f.admin("INSERT INTO bot_connections(id,user_id,supabase_subject,client_id,provider_grant_id,scopes,expires_at) SELECT $2,user_id,supabase_subject,'other',gen_random_uuid(),scopes,expires_at FROM bot_connections WHERE id=$1",[f.connectionId,connection]);
 await assert.rejects(create(await f.input({connection_id:connection,request_mode:"immediate",reply_to_request_id:root.id})),is("reply_unavailable"));
});


test("an immediate replay remains idempotent after notification configuration is removed", {skip:!authzDbUrl()}, async t=>{
 const f=await fixture(t),raw=await f.input({request_mode:"immediate"});
 const saved=await createBrowserBotRequest(f.client,f.session,raw,{conversations:true,canNotify:()=>true});
 const replay=await createBrowserBotRequest(f.client,f.session,raw,{conversations:true});
 assert.equal(replay.id,saved.id);assert.equal(replay.replayed,true);
});

test("enabled conversations preserve standard create/history/MCP when the legacy storage probe is false", {skip:!authzDbUrl()}, async t=>{
 const f=await fixture(t),statements=[];
 const legacy={async query(sql,params){
  const text=String(sql);statements.push(text);
  if(text.includes("AS references_ready"))return {rows:[{ready:false}]};
  assert.doesNotMatch(text,/\b(request_mode|due_at|conversation_id|reply_to_request_id|reference_document_ids)\b/);
  return f.client.query(sql,params);
 }};
 const saved=await createBrowserBotRequest(legacy,f.session,await f.input(),{conversations:true});
 assert.equal(saved.state,"pending");assert.equal(Object.hasOwn(saved,"request_mode"),false);
 const history=await listBrowserBotRequests(legacy,f.session,undefined,true);
 assert.equal(history.requests[0].id,saved.id);assert.equal(Object.hasOwn(history.requests[0],"request_mode"),false);
 const token=await tokenFor(f);
 const page=await useBotConnection(f.client,token,["bot_requests:read"],actor=>queryBotRequests(legacy,actor,{view:"pending",limit:10},null,{conversations:true}));
 assert.equal(page.items[0].id,saved.id);assert.equal(Object.hasOwn(page.items[0],"request_mode"),false);
 assert.equal(await readBrowserBotConversation(legacy,f.session,saved.id),null);
 const overnight=await useBotConnection(f.client,token,["bot_requests:read"],actor=>
  queryBotRequests(legacy,actor,{view:"pending",limit:1,mode:"overnight"},null,{overnight:true}));
 assert.deepEqual(overnight,{items:[],has_more:false,last:null});
 assert.equal(statements.filter(sql=>sql.includes("AS references_ready")).length,5);
 await assert.rejects(createBrowserBotRequest(legacy,f.session,await f.input({request_mode:"immediate"}),{conversations:true}),e=>e.name==="ZodError");
});

for (const sourceKind of ["task","document"]) test(`the three Document scopes complete a linked ${sourceKind} draft while unrelated drafts stay pending`,{skip:!authzDbUrl()},async t=>{
 const f=await fixture(t),scopes=["documents:read","documents:draft:create","bot_requests:read"];
 await f.admin("UPDATE bot_connections SET scopes=$2::text[] WHERE id=$1",[f.connectionId,scopes]);
 const saved=await f.create(await f.input({source_kind:sourceKind,source_id:sourceKind==="task"?f.taskId:f.documentId,include_source_text:true}));
 const token=await tokenFor(f,scopes);
 const page=await useBotConnection(f.client,token,["bot_requests:read"],(actor,db)=>queryBotRequests(db,actor,botRequestReadSchema.parse({view:"pending",limit:20}),null));
 assert.equal(page.items.length,1);assert.equal(page.items[0].operation,"create_document_draft");assert.ok(page.items[0].id===saved.id);
 const write=async(actorToken,args)=>useBotConnection(f.client,actorToken,["documents:draft:create"],(actor,db)=>runBotWrite(db,actor,"create_document_draft",args,crypto.randomUUID(),new AbortController().signal,undefined,{botRequestsEnabled:true}));
 await write(token,{request_id:crypto.randomUUID(),title:"独立した下書き",body:"依頼とは紐づかない結果"});
 const readState=async()=>(await f.admin("SELECT state FROM bot_requests WHERE id=$1",[saved.id])).rows[0].state;
 assert.equal(await readState(),"pending");
 const args={request_id:page.items[0].write_request_id,bot_request_id:page.items[0].id,project_id:page.items[0].project_id,title:"依頼の結果",body:"対象を確認した結果"};
 const {project_id:_project,...missingProject}=args;
 await assert.rejects(write(token,missingProject),isWrite("request_id_conflict"));
 assert.equal(await readState(),"pending");
 await assert.rejects(write(await tokenFor(f,scopes.filter(scope=>scope!=="bot_requests:read")),args),e=>e.message==="Unauthorized");
 assert.equal(await readState(),"pending");
 const result=await write(token,args);
 assert.equal(await readState(),"completed");
 const row=(await f.admin("SELECT result_id::text,scopes FROM bot_requests JOIN bot_connections ON bot_connections.id=bot_requests.connection_id WHERE bot_requests.id=$1",[saved.id])).rows[0];
 assert.ok(row.result_id===result.id);assert.deepEqual(row.scopes,scopes);
});

for(const role of ['renote_workers_writer','renote_prod_workers_writer']) test(`${role}: a sheet request snapshots saved columns and every row without following linked content`,{skip:!authzDbUrl()},async t=>{
 const {createSheetTemplate,sheetMarkdown}=await import('../../shared/document-sheet.ts');
 const f=await fixture(t,role),data=createSheetTemplate('post-record');
 data.rows=[{id:crypto.randomUUID(),cells:{[data.columns[0].id]:'投稿案A',[data.columns[1].id]:'進行中',[data.columns[3].id]:'https://app.example/documents/99'}},{id:crypto.randomUUID(),cells:{[data.columns[0].id]:'投稿案B',[data.columns[1].id]:'未着手',[data.columns[4].id]:'撮影メモ'}}];
 const markdown=sheetMarkdown(data);
 await f.admin("UPDATE documents SET content_format='sheet',document_kind='knowledge',post_format='article',publication_status='draft',slide_url=NULL,title='運用シート',excerpt=$2,updated_at=clock_timestamp() WHERE id=$1",[f.documentId,markdown]);
 const preview=await previewBrowserBotRequest(f.client,f.session,{source_kind:'document',source_id:f.documentId});
 const saved=await f.create(await f.input({source_kind:'document',source_id:f.documentId,expected_source_version:preview.version,include_source_text:true}));
 const stored=await f.admin('SELECT source_snapshot FROM bot_requests WHERE id=$1',[saved.id]);
 assert.equal(stored.rows[0].source_snapshot,'運用シート\n\n'+markdown);
 assert.ok(stored.rows[0].source_snapshot.includes('投稿案A'));assert.ok(stored.rows[0].source_snapshot.includes('投稿案B'));
 const token=await tokenFor(f);const page=await useBotConnection(f.client,token,['bot_requests:read'],(actor,db)=>queryBotRequests(db,actor,{view:'pending',limit:20},null));
 assert.equal(page.items[0].source_snapshot,stored.rows[0].source_snapshot);assert.equal(page.items[0].source_snapshot_truncated,false);
 await f.admin("UPDATE documents SET excerpt='依頼後の編集',updated_at=clock_timestamp() WHERE id=$1",[f.documentId]);
 assert.equal((await f.admin('SELECT source_snapshot FROM bot_requests WHERE id=$1',[saved.id])).rows[0].source_snapshot,'運用シート\n\n'+markdown);
});

test('the polling minimum is inclusive and a replay survives the moving clock', {skip:!authzDbUrl()}, async t=>{
 const f=await fixture(t),now=Date.now();t.mock.timers.enable({apis:['Date'],now});
 const raw=await f.input({request_mode:'deadline',due_at:new Date(now+300000).toISOString()});
 const saved=await createBrowserBotRequest(f.client,f.session,raw,{conversations:true});
 assert.equal(new Date(saved.due_at).getTime(),now+300000);
 t.mock.timers.setTime(now+360000);
 assert.equal((await createBrowserBotRequest(f.client,f.session,raw,{conversations:true})).id,saved.id);
});

test('notifiable deadlines may be sooner while custom polling intervals still reject early saves', {skip:!authzDbUrl()}, async t=>{
 const f=await fixture(t);
 const raw=await f.input({request_mode:'deadline',due_at:new Date(Date.now()+60000).toISOString()});
 await assert.rejects(createBrowserBotRequest(f.client,f.session,raw,{conversations:true,deadlinePolicy:{fetchIntervalMs:600000,recommendedOffsetMs:900000}}),e=>e.code==='invalid_deadline'&&Number.isFinite(Date.parse(e.minDueAt)));
 assert.equal((await f.list()).requests.length,0);
 const saved=await createBrowserBotRequest(f.client,f.session,raw,{conversations:true,canNotify:()=>true});
 assert.equal(saved.request_mode,'deadline');
});


async function reconsentedConnection(f, patch = {}) {
 const session = patch.session ?? f.session;
 const proof = await seedBotPasskeyProof(f.client, session);
 return createBotConnection(f.client, session, {clientId:patch.clientId??"fixture", providerGrantId:crypto.randomUUID(), scopes:patch.scopes??["bot_requests:read","documents:draft:create"], expiresAt:new Date(Date.now()+600000), passkeyProof:proof});
}
for (const role of ["renote_workers_writer","renote_prod_workers_writer"]) test(`${role}: same-client reconsent repairs the route and accepts the next Task request`,{skip:!authzDbUrl()},async t=>{
 const f=await fixture(t,role);
 await bindAssigneeRoute(f.client,f.session,{slot:"muse",connection_id:f.connectionId},{muse:true});
 await revokeBotConnection(f.client,f.session,f.connectionId);
 const next=await reconsentedConnection(f);
 const preview=await previewBrowserBotRequest(f.client,f.session,{source_kind:"task",source_id:String(f.taskId)},{assignees:true,muse:true});
 assert.equal(preview.assignees.find(a=>a.slot==="muse").connection_id,next);
 assert.equal(preview.assignees.find(a=>a.slot==="muse").connection_stale,false);
 const saved=await createBrowserBotRequest(f.client,f.session,await f.input({connection_id:next}),{assignees:true,muse:true});
 assert.equal(Object.hasOwn(saved,"connection_id"),false);
 assert.equal((await f.admin("SELECT connection_id::text FROM bot_requests WHERE id=$1",[saved.id])).rows[0].connection_id,next);
 assert.equal((await f.admin("SELECT revoked_at IS NOT NULL AS revoked FROM bot_connections WHERE id=$1",[f.connectionId])).rows[0].revoked,true);
});
for (const [reason, kind] of [["revoked", "task"], ["expired", "document"]]) {
 test(`owner history marks only live pending requests on a ${reason} connection and isolates reissue (${kind})`, {skip:!authzDbUrl()}, async t => {
  const f = await fixture(t);
  const source = {source_kind:kind, source_id:String(kind === "task" ? f.taskId : f.documentId)};
  const history = async () => (await listBrowserBotRequests(f.client, f.session, source, true)).requests;
  await bindAssigneeRoute(f.client, f.session, {slot:"muse", connection_id:f.connectionId}, {muse:true});
  const old = await f.create(await f.input(source));
  assert.ok(!(await history())[0].connection_disconnected);
  if (reason === "revoked") await revokeBotConnection(f.client, f.session, f.connectionId);
  else await f.admin("UPDATE bot_connections SET authorized_at=now()-interval '2 hours',expires_at=now()-interval '1 hour' WHERE id=$1", [f.connectionId]);
  const next = await reconsentedConnection(f, {scopes:ALL});
  const other = {...f.session, subject:(await f.user("unrelated")).subject};
  const foreign = await reconsentedConnection(f, {session:other});
  const token = await tokenFor(f, ALL, next);
  const received = async () => (await useBotConnection(f.client, token, ["bot_requests:read"], (actor, db) =>
   queryBotRequests(db, actor, botRequestReadSchema.parse({view:"pending"}), null))).items.map(item => item.id);
  assert.deepEqual(await received(), []);
  const rows = await history();
  assert.deepEqual(rows.map(r => [r.id,r.state,r.connection_disconnected]), [[old.id,"pending",true]]);
  assert.equal((await readBrowserBotConversation(f.client,f.session,old.id)).requests[0].connection_disconnected,true);
  assert.deepEqual((await listBrowserBotRequests(f.client,other)).requests, []);
  await assert.rejects(readBrowserBotConversation(f.client,other,old.id),is("reply_unavailable"));
  const preview = await previewBrowserBotRequest(f.client,f.session,source);
  assert.deepEqual(preview.connections.map(c => c.id), [next]);
  await assert.rejects(f.create(await f.input({...source,connection_id:foreign})), is("target_unavailable"));
  const fresh = await f.create(await f.input({...source,connection_id:next}));
  assert.deepEqual(await received(), [fresh.id]);
  assert.deepEqual((await history()).filter(r => r.connection_disconnected).map(r => [r.id,r.state,r.connection_id]), [[old.id,"pending",f.connectionId]]);
  assert.equal((await f.admin("SELECT connection_id::text FROM bot_assignee_routes WHERE user_id=$1 AND slot='muse'", [f.userId])).rows[0].connection_id,f.connectionId);
  if (reason === "revoked") await f.cancel(old.id);
  else await f.admin("UPDATE bot_requests SET created_at=now()-interval '2 hours',expires_at=now()-interval '1 hour' WHERE id=$1", [old.id]);
  assert.ok(!(await history()).some(r => r.connection_disconnected));
 });
}
for (const scenario of ["pending","different client","different owner","read-only","ambiguous"]) test(`reconsent does not move ${scenario} routes or stored requests`,{skip:!authzDbUrl()},async t=>{
 const f=await fixture(t);
 await bindAssigneeRoute(f.client,f.session,{slot:"muse",connection_id:f.connectionId},{muse:true});
 let request;
 if(scenario==="pending")request=await createBrowserBotRequest(f.client,f.session,await f.input({assignee_slot:"muse"}),{assignees:true,muse:true});
 if(scenario==="ambiguous"){
  const id=crypto.randomUUID();await f.admin("INSERT INTO bot_connections(id,user_id,supabase_subject,client_id,provider_grant_id,scopes,expires_at) VALUES($1,$2,$3,'fixture',$4,ARRAY['bot_requests:read','documents:draft:create'],clock_timestamp()+interval '1 hour')",[id,f.userId,f.subject,crypto.randomUUID()]);
  await bindAssigneeRoute(f.client,f.session,{slot:"grok",connection_id:id});
 }
 const patch=scenario==="different client"?{clientId:"another-client"}:scenario==="read-only"?{scopes:["tasks:read"]}:{};
 if(scenario==="different owner"){const other=await f.user("reconsent_other");patch.session={...f.session,subject:other.subject};}
 const next=await reconsentedConnection(f,patch);
 const routes=await f.admin("SELECT connection_id::text FROM bot_assignee_routes WHERE user_id=$1 AND slot='muse'",[f.userId]);
 assert.equal(routes.rows[0].connection_id,f.connectionId);
 if(request){
  assert.equal((await f.admin("SELECT connection_id::text FROM bot_requests WHERE id=$1",[request.id])).rows[0].connection_id,f.connectionId);
  // Browser fallback can use the new connection without changing the MCP route.
  const direct=await createBrowserBotRequest(f.client,f.session,await f.input({connection_id:next}),{assignees:true,muse:true});
  assert.equal(Object.hasOwn(direct,"connection_id"),false);
  assert.equal((await f.admin("SELECT connection_id::text FROM bot_requests WHERE id=$1",[direct.id])).rows[0].connection_id,next);
 }
});

test("received completed results stay connection-scoped and redact missing or foreign drafts", { skip: !authzDbUrl() }, async t => {
  const f = await fixture(t);
  const token = await tokenFor(f);
  const read = (auth = token) => useBotConnection(f.client, auth, ["bot_requests:read"],
    (actor, db) => queryBotRequests(db, actor, botRequestReadSchema.parse({ view: "completed" }), null));
  const saved = await f.create();
  const { write_request_id } = (await f.admin("SELECT write_request_id FROM bot_requests WHERE id=$1", [saved.id])).rows[0];
  const draft = await linked(f, "create_document_draft", {
    request_id: write_request_id, bot_request_id: saved.id, project_id: f.projectId, title: "結果", body: "本文",
  });
  const status = await f.create(await f.input({ operation: "set_task_status", target_status: "pending" }));
  const row = (await f.admin("SELECT source_version,write_request_id FROM bot_requests WHERE id=$1", [status.id])).rows[0];
  await linked(f, "set_task_status", {
    request_id: row.write_request_id, bot_request_id: status.id, task_id: f.taskId, expected_version: row.source_version, status: "pending",
  });
  const results = (await read()).items;
  assert.deepEqual(results.map(r => [r.id, r.result_id, r.result_status]), [
    [status.id, f.taskId, "pending"], [saved.id, draft.id, "draft"],
  ]);
  const other = crypto.randomUUID();
  await f.admin(`INSERT INTO bot_connections(id,user_id,supabase_subject,client_id,provider_grant_id,scopes,expires_at)
    VALUES($1,$2,$3,'other',$4,$5::text[],clock_timestamp()+interval '1 hour')`, [other, f.userId, f.subject, crypto.randomUUID(), ALL]);
  assert.deepEqual((await read(await tokenFor(f, ALL, other))).items, []);
  const foreign = await f.user("other_owner");
  await f.admin("UPDATE documents SET user_id=$1, project_id=NULL WHERE id=$2", [foreign.id, draft.id]);
  const readDraft = async () => (await read()).items.find(r => r.id === saved.id);
  assert.equal((await readDraft()).result_id, null);
  await f.admin("DELETE FROM documents WHERE id=$1", [draft.id]);
  assert.equal((await readDraft()).result_id, null);
});

test("reply results require a live owned document and the original grant, even if the parent disappears", {skip: !authzDbUrl()}, async t => {
  const f = await fixture(t);
  const token = await tokenFor(f);
  const create = async patch => createBrowserBotRequest(f.client, f.session,
    await f.input({ request_mode: "immediate", ...patch }), { conversations: true, canNotify: () => true });
  const read = async () => (await useBotConnection(f.client, token, ["bot_requests:read"], (actor, db) =>
    queryBotRequests(db, actor, { view: "pending", limit: 1 }, null, { conversations: true }))).items[0];
  const root = await create({});
  assert.equal((await read()).reply_to_result_id, null);
  await f.admin(`UPDATE bot_requests SET state='completed', completed_at=clock_timestamp(), result_id=$2,
    result_status='draft',result_version='v1' WHERE id=$1`, [root.id, f.documentId]);
  await create({ reply_to_request_id: root.id });
  assert.equal((await read()).reply_to_result_id, f.documentId);

  const other = await f.user("reply_other");
  await f.client.query("RESET ROLE");
  const project = await seedProject(f.client, other.id);
  const sameOwner = await seedProject(f.client, f.userId, "Another project");
  await f.client.query(`SET ROLE ${f.role}`);
  await f.admin("UPDATE documents SET project_id=$1 WHERE id=$2", [sameOwner, f.documentId]);
  assert.equal((await read()).reply_to_result_id, null);
  await f.admin("UPDATE documents SET project_id=$1 WHERE id=$2", [project, f.documentId]);
  assert.equal((await read()).reply_to_result_id, null);
  await f.admin("UPDATE documents SET user_id=$1 WHERE id=$2", [other.id, f.documentId]);
  assert.equal((await read()).reply_to_result_id, null);
  await f.admin("UPDATE documents SET user_id=$1, project_id=NULL WHERE id=$2", [f.userId, f.documentId]);
  assert.equal((await read()).reply_to_result_id, null);
  await f.admin("UPDATE documents SET project_id=$1,closed_at=now() WHERE id=$2", [f.projectId, f.documentId]);
  assert.equal((await read()).reply_to_result_id, null);
  await f.admin("UPDATE documents SET closed_at=NULL WHERE id=$1", [f.documentId]);
  assert.equal((await read()).reply_to_result_id, f.documentId);
  await f.admin("DELETE FROM bot_requests WHERE id=$1", [root.id]);
  assert.equal((await read()).reply_to_result_id, null);

  // Mimic a stale reference without disabling constraints or changing policies.
  const second = crypto.randomUUID();
  await f.admin(`INSERT INTO bot_connections(id,user_id,supabase_subject,client_id,provider_grant_id,scopes,expires_at)
    VALUES($1,$2,$3,'other',$4,$5::text[],clock_timestamp()+interval '1 hour')`,
    [second, f.userId, f.subject, crypto.randomUUID(), ALL]);
  const replace = async connection => f.admin(`INSERT INTO bot_requests(
    id,user_id,supabase_subject,connection_id,client_operation_id,fingerprint,source_kind,source_task_id,
    project_id,source_version,operation,instruction,write_request_id,state,completed_at,result_id,result_status,result_version)
    VALUES($1,$2,$3,$4,gen_random_uuid(),$5,'task',$6,$7,'v1','create_document_draft','sample',
    gen_random_uuid(),'completed',clock_timestamp(),$8,'draft','v1')`,
    [root.id,f.userId,f.subject,connection,"ab".repeat(32),f.taskId,f.projectId,f.documentId]);
  await replace(second);
  assert.equal((await read()).reply_to_result_id, null);
  await f.admin("DELETE FROM bot_requests WHERE id=$1", [root.id]);
  await replace(f.connectionId);
  assert.equal((await read()).reply_to_result_id, f.documentId);
  await f.admin("UPDATE documents SET protection_enabled=true,excerpt='',excerpt_ciphertext='SECRET',protection_key_version=1,protected_at=now() WHERE id=$1", [f.documentId]);
  assert.equal((await read()).reply_to_result_id, null);
  await f.admin("UPDATE documents SET protection_enabled=false,excerpt_ciphertext=NULL,protection_key_version=NULL,protected_at=NULL WHERE id=$1", [f.documentId]);
  assert.equal((await read()).reply_to_result_id, f.documentId);
  await f.admin("DELETE FROM documents WHERE id=$1", [f.documentId]);
  assert.equal((await read()).reply_to_result_id, null);
});

import { ContentKeyError } from "../src/content-protection-codec.ts";
import { changeProtection, listProtected } from "../src/content-protection.ts";
import { queryDashboard } from "../src/dashboard.ts";
import { queryHomeResume } from "../src/home-resume.ts";
import { queryMeFull } from "../src/me.ts";
import { queryTaskShow } from "../src/tasks.ts";
import { queryChannelMemos } from "../src/channels.ts";
import { addMemoChannels } from "../src/memo-collaboration.ts";
import { calendarMemos } from "../src/calendar-memos.ts";
import { createWorker } from "../src/index.ts";
import { PostgresProjectReader } from "../src/projects.ts";
import { queryDocumentShow, queryDocuments, updateDocument, deleteDocument, publishDocument } from "../src/documents.ts";
import { queryMemoShow, queryMemos, updateMemo, deleteMemo, delegateMemo } from "../src/memos.ts";

test("content protection keeps only titles visible without fresh TOTP", {skip:!authzDbUrl()}, async t => {
  const f = await fixture(t);
  const {client:c, userId:u, documentId:id} = f;
  const access = {secret:crypto.randomUUID(), session:{...f.session, authentication:{
    aal:"aal2", methods:[{method:"totp", timestamp:Math.floor(Date.now()/1000)}],
  }}};
  const body = "架空のサンプル本文";
  await f.admin("UPDATE documents SET excerpt=$1 WHERE id=$2",[body,id]);
  const request = await f.create(await f.input({source_kind:"document",source_id:id,include_source_text:true}));
  await c.query("RESET ROLE");
  for (let i=0;i<2;i++) await c.query(file("add-content-protection-production.sql"));
  await c.query(file("verify-content-protection-production.sql"));
  const other = await seedUser(c,"other_reader");
  const mid = await seedMemo(c,u,{text:body});
  await c.query("UPDATE tasks SET source_memo_id=$1,source_memo_text=$2 WHERE id=$3",[mid,body,f.taskId]);
  const start = {enabled:true,protection_label:"見出し"};
  const missingKey = {session:access.session};
  const conflict = {status:409};
  const published = await seedDocument(c,u,{publicationStatus:"published"});
  const sheet = await seedDocument(c,u);
  await c.query("UPDATE documents SET content_format='sheet' WHERE id=$1",[sheet]);
  for (const target of [published,sheet]) await assert.rejects(changeProtection(c,u,"document",target,start,access),conflict);
  const shared = await seedMemo(c,u,{sharedWith:[other]});
  await assert.rejects(changeProtection(c,u,"memo",shared,start,access),conflict);
  for (const [kind,target] of [["memo",mid],["document",id]]) {
    await assert.rejects(changeProtection(c,u,kind,target,start),{status:403});
    await assert.rejects(changeProtection(c,other,kind,target,start,access),{status:404});
    await assert.rejects(changeProtection(c,u,kind,target,start,missingKey),ContentKeyError);
    await changeProtection(c,u,kind,target,start,access);
    await assert.rejects(changeProtection(c,u,kind,target,{enabled:false},missingKey),ContentKeyError);
    await assert.rejects(changeProtection(c,u,kind,target,{enabled:false}),{status:403});
  }
  assert.equal((await c.query("SELECT source_snapshot FROM bot_requests WHERE id=$1",[request.id])).rows[0].source_snapshot,null);
  const taskCopy = async () => (await c.query("SELECT source_memo_text FROM tasks WHERE id=$1",[f.taskId])).rows[0].source_memo_text;
  assert.equal(await taskCopy(),"");
  const state = (await c.query(`SELECT excerpt,excerpt_ciphertext,memo_text,memo_text_ciphertext,ai_suggestion
    FROM documents,memos WHERE documents.id=$1 AND memos.id=$2`,[id,mid])).rows[0];
  assert.equal(state.excerpt+state.memo_text,"");
  assert.deepEqual(state.ai_suggestion,{});
  for(const encrypted of [state.excerpt_ciphertext,state.memo_text_ciphertext]) assert.match(encrypted,/^v1\./);
  assert.equal((await listProtected(c,u)).items.length,2);
  assert.deepEqual((await listProtected(c,other)).items,[]);
  await assert.rejects(updateDocument(c,u,id,{excerpt:"変更"},missingKey),ContentKeyError);
  await assert.rejects(updateMemo(c,u,mid,{memo_text:"変更"},missingKey),ContentKeyError);
  assert.equal((await queryDocumentShow(c,u,id)).document.locked,true);
  assert.equal((await queryMemoShow(c,u,mid)).memo.memo_text,"見出し");
  assert.equal((await queryDocumentShow(c,u,id,access)).document.body,body);
  assert.equal((await queryMemoShow(c,u,mid,access)).memo.memo_text,body);
  assert.equal((await queryDocuments(c,u,{q:body,paginate:false})).documents.length,0);
  assert.equal((await queryMemos(c,u,{q:body})).memos.length,0);
  await assert.rejects(queryBotDocument(c,{userId:u,kind:"bot",scopes:["documents:read"]},{id}));
  const channel = await seedChannel(c,u,{memberIds:[other]});
  await assert.rejects(addMemoChannels(c,u,mid,[channel.id]));
  await assert.rejects(delegateMemo(c,u,mid));
  await assert.rejects(publishDocument(c,u,id),conflict);
  await assert.rejects(updateDocument(c,u,id,{document_kind:"post"},access),conflict);
  const listId = await seedCalendarList(c,u);
  const list = {kind:"lists",id:listId};
  const calendar = await seedMemo(c,u,{text:"カレンダー用"});
  await c.query("UPDATE memos SET calendar_list_id=$1 WHERE id=$2",[listId,calendar]);
  await assert.rejects(changeProtection(c,u,"memo",calendar,start,access),conflict);
  for (const response of [
    await queryDashboard(c,u), await queryHomeResume(c,u), await queryMeFull(c,u),
    await queryTaskShow(c,u,f.taskId), await queryChannelMemos(c,other,channel.slug,{page:1,perPage:10}),
    await calendarMemos(c,u,list), await queryMemos(c,u,{}), await queryDocuments(c,u,{paginate:false}),
  ]) assert.doesNotMatch(JSON.stringify(response),/架空のサンプル本文|ciphertext/);
  const env = {SUPABASE_URL:"https://example.invalid",SUPABASE_JWT_SECRET:crypto.randomUUID()};
  const worker = createWorker(async (config,session) => new PostgresProjectReader(c,u,[],{
    session,secret:config.CONTENT_PROTECTION_KEY,
  }));
  const now = Math.floor(Date.now()/1000);
  async function read(path,aal,timestamp,secret) {
    const token = await new SignJWT({role:"authenticated",session_id:crypto.randomUUID(),aal,amr:[{method:"totp",timestamp}]})
      .setProtectedHeader({alg:"HS256"}).setSubject(f.subject).setIssuer(env.SUPABASE_URL+"/auth/v1")
      .setAudience("authenticated").setIssuedAt().setExpirationTime("5m").sign(new TextEncoder().encode(env.SUPABASE_JWT_SECRET));
    return worker.fetch(new Request("https://worker.example/api/v1/"+path,{headers:{authorization:"Bearer "+token}}),
      {...env,CONTENT_PROTECTION_KEY:secret});
  }
  for(const path of ["documents/"+id,"documents/"+id+"/markdown","memos/"+mid]) {
    for(const [aal,ts] of [["aal1",now],["aal2",now-601],["aal2",now+90]]) {
      const res = await read(path,aal,ts,access.secret);
      assert.equal(res.status,403);
      const locked = await res.json();
      assert.equal(locked.error.code,"protection_locked");
      assert.doesNotMatch(JSON.stringify(locked),/架空のサンプル本文|ciphertext/);
    }
    assert.equal((await read(path,"aal2",now)).status,503);
    const res = await read(path,"aal2",now,access.secret);
    assert.equal(res.status,200);
    assert.equal(res.headers.get("cache-control"),"private, no-store");
    const text = await res.text();
    assert.ok(text.includes(body));
    assert.doesNotMatch(text,/ciphertext/);
  }
  await assert.rejects(updateDocument(c,u,id,{excerpt:"changed"}),{status:403});
  await assert.rejects(updateMemo(c,u,mid,{memo_text:"changed"}),{status:403});
  await assert.rejects(deleteDocument(c,u,id),{status:403});
  await assert.rejects(deleteMemo(c,u,mid),{status:403});
  await updateDocument(c,u,id,{excerpt:"edited"},access);
  await updateDocument(c,u,id,{title:"新しいタイトル"});
  await updateMemo(c,u,mid,{memo_text:"edited"},access);
  for (const [kind,target] of [["memo",mid],["document",id]])
    await changeProtection(c,u,kind,target,{enabled:false},access);
  assert.equal((await queryDocumentShow(c,u,id)).document.body,"edited");
  assert.equal((await queryMemoShow(c,u,mid)).memo.memo_text,"edited");
  assert.equal(await taskCopy(),"edited");
  const cleared = await c.query("SELECT excerpt_ciphertext,memo_text_ciphertext FROM documents,memos WHERE documents.id=$1 AND memos.id=$2",[id,mid]);
  assert.deepEqual(cleared.rows[0],{excerpt_ciphertext:null,memo_text_ciphertext:null});
});

test("document history and conversation retain only the request across a project boundary", {skip: !authzDbUrl()}, async t => {
  const f = await fixture(t);
  const source = {source_kind:"document", source_id:f.documentId};
  const root = await f.create(await f.input(source));
  const {write_request_id} = (await f.admin("SELECT write_request_id FROM bot_requests WHERE id=$1", [root.id])).rows[0];
  const draft = await linked(f, "create_document_draft", {
    request_id:write_request_id, bot_request_id:root.id, project_id:f.projectId, title:"結果", body:"元の本文",
  });
  const check = async visible => {
    const conversation = await readBrowserBotConversation(f.client, f.session, root.id);
    for (const page of [await listBrowserBotRequests(f.client, f.session, source, true), await f.list(), conversation]) {
      assert.deepEqual(page.requests.map(r => [r.id, r.result_id]), [[root.id, visible ? draft.id : null]]);
    }
    const [result] = conversation.requests;
    assert.equal(result.result_available, visible);
    if (!visible) {
      assert.equal(result.result_title, null);
      assert.equal(result.result_text, null);
      assert.ok(!result.result_text_truncated);
    }
  };
  await check(true);
  await f.admin("UPDATE documents SET project_id=NULL,title='別の題名',excerpt='別の本文' WHERE id=$1", [draft.id]);
  await check(false);
  await f.admin("UPDATE documents SET project_id=NULL WHERE id=$1", [f.documentId]);
  await check(true);
  await f.admin("UPDATE documents SET closed_at=now() WHERE id=$1", [f.documentId]);
  await check(false);
});

test("sent and received completed pages use descending IDs on timestamp ties with or without conversations", { skip: !authzDbUrl() }, async t => {
  const f = await museSenderFixture(t, "renote_prod_workers_writer");
  await bindAssigneeRoute(f.client, f.session, { slot: "muse", connection_id: f.muse }, { muse: true });
  const results = new Map();
  for (let i = 0; i < 2; i++) {
    const saved = await f.send({ ...f.request, client_operation_id: crypto.randomUUID() });
    const [pending] = (await f.read(f.receiver, "received", "pending")).items;
    const draft = await useBotConnection(f.client, f.receiver, f.receiver.scopes, (actor, db) =>
      runBotWrite(db, actor, "create_document_draft", {
        request_id: pending.write_request_id, bot_request_id: saved.id, project_id: pending.project_id,
        title: "fixture", body: "fixture",
      }, crypto.randomUUID(), new AbortController().signal, undefined, { botRequestsEnabled: true, assigneesEnabled: true }));
    results.set(saved.id, draft.id);
  }
  const ids = [...results.keys()].sort().reverse();
  const at = "2025-01-01T12:34:56.123456Z";
  await f.admin("UPDATE bot_requests SET created_at=$1 WHERE id=ANY($2::uuid[])", [at, ids]);
  for (const [direction, token] of [["sent", f.sender], ["received", f.receiver]]) {
    for (const conversations of [false, true]) {
      let cursor = null;
      for (const [index, id] of ids.entries()) {
        const page = await useBotConnection(f.client, token, token.scopes, (actor, db) =>
          queryBotRequests(db, actor, { direction, view: "completed", limit: 1 }, cursor, { delegation: true, conversations }));
        assert.equal(page.has_more, index === 0);
        assert.deepEqual(page.last, { at, id });
        cursor = page.last;
        assert.equal(page.items.length, 1);
        const [item] = page.items;
        assert.deepEqual([item.id, item.state, item.result_id, item.result_status], [id, "completed", results.get(id), "draft"]);
        assert.equal(item.source_snapshot, null);
        for (const key of ["conversation_id", "request_mode", "due_at", "reply_to_request_id"])
          assert.equal(Object.hasOwn(item, key), conversations, key);
        if (conversations) assert.equal(item.conversation_id, id);
        assert.equal(Object.hasOwn(item, "reply_to_result_id"), conversations && direction === "received");
      }
    }
  }
});

test("sent and received references and linked replays respect draft movement, closure and protection", {skip: !authzDbUrl()}, async t => {
  const f = await museSenderFixture(t, "renote_prod_workers_writer");
  await bindAssigneeRoute(f.client, f.session, {slot:"muse", connection_id:f.muse}, {muse:true});
  const saved = await f.send(f.request);
  const [pending] = (await f.read(f.receiver, "received", "pending")).items;
  const args = {request_id:pending.write_request_id, project_id:pending.project_id, title:"結果", body:"本文", bot_request_id:saved.id};
  const write = () => useBotConnection(f.client, f.receiver, f.receiver.scopes, (actor,db) =>
    runBotWrite(db, actor, "create_document_draft", args, crypto.randomUUID(), new AbortController().signal, undefined, {botRequestsEnabled:true,assigneesEnabled:true}));
  const draft = await write();
  const check = async visible => {
    assert.deepEqual((await f.read(f.sender,"sent")).items.map(r => r.result_id), visible ? [draft.id] : []);
    assert.deepEqual((await f.read(f.receiver,"received")).items.map(r => r.result_id), [visible ? draft.id : null]);
    if (visible) assert.equal((await write()).id, draft.id);
    else await assert.rejects(write(), isWrite("target_unavailable"));
  };
  await check(true);
  const destination = (await f.admin(`INSERT INTO projects(user_id,name,last_activity_at,created_at,updated_at)
    VALUES ($1,'移動先',now(),now(),now()) RETURNING id::text`, [f.userId])).rows[0].id;
  await f.admin("UPDATE documents SET project_id=$1 WHERE id=$2", [destination,draft.id]);
  await check(false);
  await f.admin("UPDATE documents SET project_id=$1,closed_at=now() WHERE id=$2", [f.projectId,draft.id]);
  await check(false);
  await f.admin("UPDATE documents SET closed_at=NULL WHERE id=$1", [draft.id]);
  await check(true);
  await f.admin("UPDATE documents SET protection_enabled=true,excerpt='',excerpt_ciphertext='SECRET',protection_key_version=1,protected_at=now() WHERE id=$1", [draft.id]);
  await check(false);
});

// Count client.query calls, not statements or wire round trips. Keep setup,
// SET ROLE, arguments and returned content out of the trace.
function requestQueryKind(sql) {
  if (sql.startsWith("BEGIN")) return "begin";
  if (sql.includes("pg_advisory_xact_lock_shared")) return "lock";
  if (sql.includes("FROM bot_connections c")) return "grant";
  if (sql.includes("pg_attribute")) return "schema";
  if (sql.startsWith("SAVEPOINT")) return "savepoint";
  if (sql.startsWith("RELEASE SAVEPOINT")) return "release";
  if (sql.includes("AS cursor_at")) return "list";
  if (sql.includes("FROM bot_requests") && sql.includes("FOR SHARE")) return "delivery lock";
  if (sql.includes("INSERT INTO context_request_sources")) return "receipt";
  if (sql === "COMMIT") return "commit";
  return "other";
}

// The existing phase 2 pass installs delivery tracking and overnight storage.
if (process.env.AUTHZ_CONTEXT_SCHEMA === "phase2") {
  for (const [scenario, assignees, references, total] of [
    ["plain", false, false, 7],
    ["assigned", true, false, 9],
    ["assigned with delivery", true, true, 11],
  ]) test("phase 2 request list query budget: " + scenario, { skip: !authzDbUrl() }, async t => {
    const f = await fixture(t);
    if (assignees) await bindAssigneeRoute(f.client, f.session, { slot: "grok", connection_id: f.connectionId });
    const input = await f.input({
      ...(assignees ? { assignee_slot: "grok" } : {}),
      ...(references ? { reference_document_ids: [f.documentId] } : {}),
    });
    const saved = await createBrowserBotRequest(f.client, f.session, input, { assignees });
    const token = await tokenFor(f);
    const calls = [];
    const client = { query(sql, params) {
      calls.push(requestQueryKind(sql));
      return f.client.query(sql, params);
    } };
    const page = await useBotConnection(client, token, ["bot_requests:read"], (actor, db) =>
      queryBotRequests(db, actor, { view: "pending", limit: 20 }, null, { assignees }));

    assert.equal(calls.filter(kind => kind === "schema").length, 2, "schema probes");
    assert.equal(calls.length, total, "BEGIN through COMMIT");
    assert.deepEqual(calls, [
      "begin", "lock", "grant", "schema", "schema",
      ...(assignees ? ["savepoint", "list", "release"] : ["list"]),
      ...(references ? ["delivery lock", "receipt"] : []), "commit",
    ]);
    assert.deepEqual(page.items.map(item => item.id), [saved.id]);
    assert.equal(page.items[0].instruction.includes(`/documents/${f.documentId}`), references);
    const receipts = await f.admin("SELECT parent_id::text FROM context_request_sources WHERE request_id=$1", [saved.id]);
    assert.deepEqual(receipts.rows.map(row => row.parent_id), references ? [f.documentId] : []);
    assert.equal((await f.admin("SELECT state FROM bot_requests WHERE id=$1", [saved.id])).rows[0].state, "pending");
  });

  test("phase 2 request list advances past held references and records only the returned page", { skip: !authzDbUrl() }, async t => {
    const f = await fixture(t);
    const options = { conversations: true, overnight: true };
    const standard = await f.create();
    const closed = await seedDocument({ query: f.admin }, f.userId, { projectId: f.projectId });
    const night = async () => {
      const input = await f.input({ request_mode: "overnight", reference_document_ids: [closed, f.documentId] });
      delete input.instruction;
      return createBrowserBotRequest(f.client, f.session, input, options);
    };
    const [held, visible] = [(await night()).id, (await night()).id].sort();
    await f.admin("UPDATE documents SET closed_at=now() WHERE id=$1", [closed]);
    // Equal timestamps force both directions to use the UUID tie-breaker.
    await f.admin(`UPDATE bot_requests SET created_at='2026-01-01T00:00:00.000123Z',
      instruction=CASE WHEN id=$1 THEN '参考資料：[unfinished' ELSE instruction END
      WHERE id IN ($1,$2)`, [held, visible]);
    const token = await tokenFor(f);
    const read = (mode, cursor = null) => useBotConnection(f.client, token, ["bot_requests:read"], (actor, db) =>
      queryBotRequests(db, actor, { view: "pending", mode, limit: 1 }, cursor, options));
    const receipts = async () => (await f.admin(`SELECT request_id, parent_kind, parent_id::text
      FROM context_request_sources WHERE owner_id=$1`, [f.userId])).rows;

    const first = await read();
    assert.deepEqual(first.items.map(item => item.id), [standard.id]);
    assert.equal(first.has_more, true);
    assert.equal(first.last.id, standard.id);
    const skipped = await read("overnight");
    const at = "2026-01-01T00:00:00.000123Z";
    assert.deepEqual(skipped, { items: [], has_more: true, last: { id: held, at } });
    assert.deepEqual(await receipts(), []);
    const next = await read("overnight", skipped.last);
    assert.equal(next.has_more, false);
    assert.deepEqual(next.last, { id: visible, at });
    assert.deepEqual(next.items.map(item => [item.id, item.request_mode, item.conversation_id]),
      [[visible, "overnight", visible]]);
    assert.ok(next.items[0].due_at);
    assert.ok(next.items[0].instruction.includes(`(/documents/${f.documentId})`));
    assert.ok(!next.items[0].instruction.includes(`(/documents/${closed})`));
    const descending = await read(undefined, first.last);
    assert.deepEqual(descending.items.map(item => item.id), [visible]);
    assert.deepEqual(descending.last, next.last);
    assert.equal(descending.has_more, true);
    assert.deepEqual(await read(undefined, descending.last), { items: [], has_more: false, last: null });
    assert.deepEqual(await receipts(), [{ request_id: visible, parent_kind: "document", parent_id: f.documentId }]);
    const rows = await f.admin("SELECT state FROM bot_requests WHERE user_id=$1", [f.userId]);
    assert.deepEqual(rows.rows.map(row => row.state), ["pending", "pending", "pending"]);
  });
}
