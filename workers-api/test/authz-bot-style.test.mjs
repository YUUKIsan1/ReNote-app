// CI-only real PostgreSQL contract. Local execution deliberately skips without AUTHZ_TEST_DATABASE_URL.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {authzSchemaSql} from '../scripts/schema-source.mjs';
import {authzDbUrl,authzInitOnce,makeAuthzDb,seedUser,seedProject,seedDocument} from './helpers/authz-db.mjs';
import {queryBotDocument,queryBotDocuments} from "../src/bot-documents.ts";
import {queryBotTasks,queryBotResumeCards} from "../src/bot-reads.ts";
import {deleteAccount,markWithdrawalStarted} from '../src/account-writes.ts';
import {seedMemo, seedTask} from "./helpers/authz-db.mjs";
import {reviewBrowserBotRequest} from "../src/bot-inbox.ts";
import {countOvernightRequests} from "../src/bot-overnight-wake.ts";
import {createBrowserBotRequest, readBrowserOvernightQueue, queryBotRequests} from "../src/bot-requests.ts";
import {contextPackSchema, queryBotContextPack, queryBrowserContextPack} from "../src/bot-context-pack.ts";
import {useBotConnection} from '../src/bot-connections.ts';
import {readBrowserStyleSettings,saveBrowserStyleSettings,queryBotStyleNote,BotStyleTargetError,BotStyleUnavailableError} from '../src/bot-style.ts';
import {createSheetTemplate} from '../../shared/document-sheet.ts';
const READY=!!authzDbUrl();
const file=n=>readFileSync(new URL(`../sql/${n}`,import.meta.url),'utf8');
const roles=['renote_workers_writer','renote_prod_workers_writer','workers_reader','renote_prod_workers_reader','anon','authenticated','service_role'];
const writers='renote_workers_writer,renote_prod_workers_writer';
const setup=`DO $$ DECLARE r text; BEGIN FOREACH r IN ARRAY ARRAY[${roles.map(r=>`'${r}'`).join(',')}] LOOP
 IF to_regrole(r) IS NULL THEN EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOBYPASSRLS',r); END IF; END LOOP; END $$;
 GRANT USAGE ON SCHEMA public TO ${roles.join(',')};
 GRANT SELECT ON users,projects,tasks,documents,withdrawn_users,withdrawal_storage_cleanups TO ${writers};
 -- FOR SHARE uses the same title UPDATE privilege already held by the production writer.
 GRANT UPDATE(title) ON documents TO ${writers};`;
const chain=['product-events-lifecycle-production.sql','create-bot-connections-production.sql','create-bot-writes-production.sql','audit-lifecycle-production.sql','bot-refresh-reuse-production.sql',
 'create-bot-requests-production.sql','add-bot-assignee-routes-production.sql','add-muse-mcp-production.sql','add-bot-request-conversations-production.sql',
 'create-document-sheets-production.sql','add-bot-document-append-production.sql','add-bot-request-overnight-production.sql',
 'add-bot-request-reviews-production.sql','create-bot-style-settings-production.sql'];
async function fixture(t,role='renote_prod_workers_writer',isolated=false){
 const {client:c}=await makeAuthzDb();await authzInitOnce(c,'public._bot_style_fixture','DROP SCHEMA public CASCADE; CREATE SCHEMA public;\n'+authzSchemaSql()+setup+chain.map(file).join('\n')+(isolated ? `\n-- isolated fixture ${crypto.randomUUID()}` : ''));
 t.after(async()=>{await c.query('RESET ROLE');c.release();});
 const user=async name=>{const id=await seedUser(c,name);return {id,subject:(await c.query('SELECT supabase_id::text FROM users WHERE id=$1',[id])).rows[0].supabase_id};};
 const owner=await user('style_owner'),other=await user('style_other'),project=await seedProject(c,owner.id,'P');
 const page=await seedDocument(c,owner.id,{projectId:project}),foreign=await seedDocument(c,other.id);
 await c.query("UPDATE documents SET title='スタイル',excerpt=$2 WHERE id=$1",[page,'😀'.repeat(6000)]);
 const data=createSheetTemplate('shot-list');data.rows=Array.from({length:25},(_,i)=>({id:crypto.randomUUID(),cells:{[data.columns[0].id]:'row-'+i,[data.columns[1].id]:'未着手'}}));
 const sheet=(await c.query(`INSERT INTO documents(user_id,title,document_type,document_kind,post_format,publication_status,content_format,excerpt,project_id,generated_at,created_at,updated_at)
 VALUES($1,'数字','draft','knowledge','article','draft','sheet','',$2,NOW(),NOW(),NOW()) RETURNING id::text`,[owner.id,project])).rows[0].id;
 await c.query('INSERT INTO document_sheets(document_id,user_id,data) VALUES($1,$2,$3)',[sheet,owner.id,JSON.stringify(data)]);
 const connection=async(user,scopes=['documents:read'])=>{
  const id=crypto.randomUUID(),grant=crypto.randomUUID();await c.query(`INSERT INTO bot_connections(id,user_id,supabase_subject,client_id,provider_grant_id,scopes,expires_at)
  VALUES($1,$2,$3,'style-fixture',$4,$5,clock_timestamp()+interval '1 day')`,[id,user.id,user.subject,grant,scopes]);
  return {subject:user.subject,connectionId:id,clientId:'style-fixture',providerGrantId:grant,issuer:'https://issuer.example',resource:'https://worker.example/mcp',scopes,consentVersion:1,expiresAt:Math.floor(Date.now()/1000)+300};
 };
 const token=await connection(owner);
 const as=async(fn)=>{await c.query(`SET ROLE ${role}`);try{return await fn();}finally{await c.query('RESET ROLE');}};
 const session={kind:'browser',subject:owner.subject,claims:{}};
 const save=v=>as(()=>saveBrowserStyleSettings(c,session,v)),get=()=>as(()=>readBrowserStyleSettings(c,session));
 const bot=(t=token)=>as(()=>useBotConnection(c,t,['documents:read'],(session,c)=>queryBotStyleNote(c,session)));
 const review=async(user,source,result,conn,note)=>{
  await c.query(`INSERT INTO bot_requests(id,user_id,supabase_subject,connection_id,client_operation_id,fingerprint,source_kind,source_document_id,source_version,operation,instruction,write_request_id,
    state,created_at,completed_at,result_id,result_status,result_version,owner_review,owner_reviewed_at,owner_review_note,owner_review_operation_id)
    VALUES($1,$2,$3,$4,$5,$6,'document',$7,'1:stamp','create_document_draft','PRIVATE_INSTRUCTION',$8,'completed',clock_timestamp()-interval '1 minute',clock_timestamp(),$9,'draft','1:stamp',$10,clock_timestamp(),$11,$12)`,
  [crypto.randomUUID(),user.id,user.subject,conn,crypto.randomUUID(),'a'.repeat(64),source,crypto.randomUUID(),result,note?'redo':'accepted',note??null,crypto.randomUUID()]);
 };
 return {c,owner,other,page,sheet,foreign,data,project,token,connection,session,as,save,get,bot,review};
}
for(const role of ['renote_workers_writer','renote_prod_workers_writer'])test(`style settings owner/format/partial update and trigger guard (${role})`,{skip:!READY},async t=>{
 const f=await fixture(t,role);assert.deepEqual(await f.get(),{style_document:null,metrics_sheet:null});
 await f.save({style_document_id:f.page,metrics_sheet_id:f.sheet});
 assert.equal((await f.get()).style_document.id,f.page);assert.equal((await f.get()).metrics_sheet.id,f.sheet);
 for(const bad of [{style_document_id:f.foreign},{style_document_id:f.sheet},{metrics_sheet_id:f.page}])await assert.rejects(f.save(bad),BotStyleTargetError);
 await f.save({style_document_id:null});assert.equal((await f.get()).style_document,null);assert.equal((await f.get()).metrics_sheet.id,f.sheet);
 await assert.rejects(f.c.query('UPDATE bot_style_settings SET style_document_id=$2 WHERE user_id=$1',[f.owner.id,f.foreign]),e=>e.code==='42501');
 await f.c.query('DELETE FROM documents WHERE id=$1',[f.sheet]);assert.equal((await f.get()).metrics_sheet,null);
});
test('style read includes own bounded body/newest rows/all own feedback without requiring request/append scopes', {skip:!READY},async t=>{
 const f=await fixture(t);await f.save({style_document_id:f.page,metrics_sheet_id:f.sheet});
 const otherConnection=await f.connection(f.owner),foreignConnection=await f.connection(f.other);
 await f.review(f.owner,f.page,f.page,otherConnection.connectionId,'短く');await f.review(f.other,f.foreign,f.foreign,foreignConnection.connectionId,'PRIVATE_OTHER_NOTE');
 const result=await f.bot();assert.equal(result.style_note.id,f.page);assert.equal(result.style_note.body_bytes,24000);assert.equal(result.style_note.truncated,true);assert.ok(Buffer.byteLength(result.style_note.body)<=16384);
 assert.equal(result.metrics.rows.length,20);assert.equal(result.metrics.rows[0].cells[f.data.columns[0].id],'row-24');assert.equal(result.recent_feedback.length,1);assert.equal(result.recent_feedback[0].note,'短く');
 assert.ok(!JSON.stringify(result).includes('PRIVATE_'));
 const denied=await f.bot(foreignConnection);assert.equal(denied.style_note,null);assert.equal(denied.metrics,null);assert.equal(denied.recent_feedback.length,1);assert.equal(denied.recent_feedback[0].note,'PRIVATE_OTHER_NOTE');
 await f.c.query('DELETE FROM documents WHERE id=$1',[f.page]);assert.equal((await f.bot()).style_note,null);
});
test('style RLS/definers reject missing actor, foreign subject, revoked/expired/no-scope grants, and Bot writes', {skip:!READY},async t=>{
 const f=await fixture(t);await f.save({style_document_id:f.page,metrics_sheet_id:f.sheet});
 await f.as(async()=>{assert.equal((await f.c.query('SELECT * FROM bot_style_settings')).rows.length,0);assert.equal((await f.c.query('SELECT * FROM read_bot_style_feedback()')).rows.length,0);assert.equal((await f.c.query('SELECT * FROM read_bot_style_metrics()')).rows.length,0);});
 await assert.rejects(f.bot({...f.token,subject:f.other.subject}));
 const noScope=await f.connection(f.owner,['tasks:read']);await assert.rejects(f.bot(noScope));
 await f.as(()=>useBotConnection(f.c,f.token,['documents:read'],async(_,c)=>{
  assert.equal((await c.query('UPDATE bot_style_settings SET style_document_id=NULL WHERE user_id=$1',[f.owner.id])).rowCount,0);
 }));
 await f.c.query('UPDATE bot_connections SET revoked_at=clock_timestamp() WHERE id=$1',[f.token.connectionId]);await assert.rejects(f.bot());
 const expired=await f.connection(f.owner);await f.c.query("UPDATE bot_connections SET authorized_at=clock_timestamp()-interval '1 day',expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",[expired.connectionId]);await assert.rejects(f.bot(expired));
});
test('owner changes clear references and withdrawal cascade deletes settings', {skip:!READY},async t=>{
 const f=await fixture(t);await f.save({style_document_id:f.page});await f.c.query('UPDATE documents SET user_id=$2,project_id=NULL WHERE id=$1',[f.page,f.other.id]);assert.equal((await f.get()).style_document,null);
 assert.equal((await f.c.query('SELECT style_document_id FROM bot_style_settings WHERE user_id=$1',[f.owner.id])).rows[0].style_document_id,null);
 assert.equal(await deleteAccount(f.c,f.owner.subject),true);assert.equal((await f.c.query('SELECT 1 FROM bot_style_settings WHERE user_id=$1',[f.owner.id])).rows.length,0);await assert.rejects(f.bot());
});
test('review columns absent yield empty feedback; missing style SQL degrades without SQL error', {skip:!READY},async t=>{
 const f=await fixture(t);await f.save({style_document_id:f.page});
 // Transactional DDL is rolled back so subsequent fixtures keep the production chain.
 await f.c.query('BEGIN');
 try {await f.c.query('ALTER TABLE bot_requests DROP COLUMN owner_review CASCADE, DROP COLUMN owner_review_note CASCADE, DROP COLUMN owner_reviewed_at CASCADE');
  await f.c.query("SELECT set_config('renote.bot_request_actor','bot',true),set_config('renote.bot_subject',$1,true),set_config('renote.bot_connection_id',$2,true)",[f.owner.subject,f.token.connectionId]);
  await f.c.query('SET LOCAL ROLE renote_prod_workers_writer');assert.deepEqual((await f.c.query('SELECT * FROM read_bot_style_feedback()')).rows,[]);
 }finally{await f.c.query('ROLLBACK');}
 await f.c.query('ALTER TABLE bot_style_settings RENAME TO _hidden_bot_style_settings');
 try{assert.deepEqual(await f.bot(),{style_note:null,metrics:null,recent_feedback:[]});await assert.rejects(f.get(),BotStyleUnavailableError);}
 finally{await f.c.query('ALTER TABLE _hidden_bot_style_settings RENAME TO bot_style_settings');}
 const checks=(await f.c.query(file('verify-bot-style-settings-production.sql'))).rows[0];assert.ok(Object.values(checks).every(v=>v===true),JSON.stringify(checks));
});

test('feedback caps at 20 and SQL reapply/role revokes retain private boundaries', {skip:!READY},async t=>{
 const f=await fixture(t);await f.save({style_document_id:f.page});
 for(let i=0;i<23;i++)await f.review(f.owner,f.page,f.page,f.token.connectionId,i%2?'note-'+i:null);
 const result=await f.bot();assert.equal(result.recent_feedback.length,20);assert.equal(result.recent_feedback[0].decision,'accepted');assert.equal(result.recent_feedback[1].note,'note-21');
 await f.c.query(file('create-bot-style-settings-production.sql'));
 const checks=(await f.c.query(file('verify-bot-style-settings-production.sql'))).rows[0];assert.ok(Object.values(checks).every(v=>v===true),JSON.stringify(checks));
 for(const role of ['workers_reader','renote_prod_workers_reader','anon','authenticated','service_role']){
  await f.c.query(`SET ROLE ${role}`);
  try{await assert.rejects(f.c.query('SELECT * FROM bot_style_settings'),e=>e.code==='42501');await assert.rejects(f.c.query('SELECT * FROM read_bot_style_feedback()'),e=>e.code==='42501');await assert.rejects(f.c.query('SELECT * FROM read_bot_style_metrics()'),e=>e.code==='42501');}
  finally{await f.c.query('RESET ROLE');}
 }
 // Even the narrow definer functions re-check revocation independently from useBotConnection.
 await f.c.query('UPDATE bot_connections SET revoked_at=clock_timestamp() WHERE id=$1',[f.token.connectionId]);
 await f.c.query('BEGIN');
 try{await f.c.query("SELECT set_config('renote.bot_request_actor','bot',true),set_config('renote.bot_subject',$1,true),set_config('renote.bot_connection_id',$2,true)",[f.owner.subject,f.token.connectionId]);await f.c.query('SET LOCAL ROLE renote_prod_workers_writer');assert.deepEqual((await f.c.query('SELECT * FROM read_bot_style_feedback()')).rows,[]);assert.deepEqual((await f.c.query('SELECT * FROM read_bot_style_metrics()')).rows,[]);}
 finally{await f.c.query('ROLLBACK');}
});

test('style verify detects metrics/release helper absence, wrong attributes and exposed execution', {skip:!READY},async t=>{
 const f=await fixture(t);
 const verify=async()=> (await f.c.query(file('verify-bot-style-settings-production.sql'))).rows[0];
 assert.ok(Object.values(await verify()).every(v=>v===true));
 for(const [sql,key] of [
  ['DROP FUNCTION public.read_bot_style_metrics()','style_metrics_ready'],
  ['DROP TRIGGER documents_release_bot_style ON documents; DROP FUNCTION public.release_bot_style_reference()','style_release_ready'],
  ['ALTER FUNCTION public.read_bot_style_metrics() SECURITY INVOKER','style_metrics_ready'],
  ['ALTER FUNCTION public.release_bot_style_reference() SET search_path=public,pg_catalog','style_release_ready'],
  ['GRANT EXECUTE ON FUNCTION public.read_bot_style_metrics() TO renote_prod_workers_reader','style_metrics_ready'],
  ['GRANT EXECUTE ON FUNCTION public.release_bot_style_reference() TO renote_prod_workers_writer','style_release_ready'],
  ['GRANT EXECUTE ON FUNCTION public.read_bot_style_metrics() TO PUBLIC','style_metrics_ready'],
  ['CREATE ROLE _style_verify_owner_fixture NOLOGIN NOSUPERUSER NOBYPASSRLS; GRANT USAGE,CREATE ON SCHEMA public TO _style_verify_owner_fixture; ALTER FUNCTION public.read_bot_style_metrics() OWNER TO _style_verify_owner_fixture','style_definer_owners_ready'],
 ]){
  await f.c.query('BEGIN');
  try{await f.c.query(sql);assert.equal((await verify())[key],false,key);}
  finally{await f.c.query('ROLLBACK');}
 }
 assert.ok(Object.values(await verify()).every(v=>v===true));
});

test('invalid stored metrics keeps the valid style and feedback on the real grant boundary', {skip:!READY},async t=>{
 const f=await fixture(t);await f.save({style_document_id:f.page,metrics_sheet_id:f.sheet});
 await f.review(f.owner,f.page,f.page,f.token.connectionId,null);
 // Valid DB envelope, invalid application column identity: model parsing must not discard the other sources.
 await f.c.query('UPDATE document_sheets SET data=$2::jsonb,revision=revision+1 WHERE document_id=$1',[f.sheet,JSON.stringify({version:1,columns:[{id:'invalid',name:'項目名',type:'text'}],rows:[]})]);
 const result=await f.bot();assert.equal(result.metrics,null);assert.equal(result.style_note.id,f.page);assert.equal(result.recent_feedback.length,1);
});

async function contextFixture(t, isolated=false) {
  const f = await fixture(t,undefined,isolated);
  const { c, owner } = f;
  await c.query(file("add-bot-context-pack-production.sql"));
  await c.query(file("add-bot-context-pack-production.sql"));
  await c.query("GRANT SELECT ON memos TO renote_prod_workers_writer; GRANT UPDATE(title) ON tasks TO renote_prod_workers_writer; GRANT UPDATE(name) ON projects TO renote_prod_workers_writer");
  const scopes = ["context:read", "bot_requests:read", "documents:draft:create"];
  const token = await f.connection(owner, scopes);
  const read = (args, grant = token) => f.as(() => useBotConnection(c, grant, ["context:read"],
    (session, client) => queryBotContextPack(client, session, contextPackSchema.parse(args), true)));
  const received = () => f.as(() => useBotConnection(c, token, ["bot_requests:read"],
    (session, client) => queryBotRequests(client, session, {view:"pending", limit:20}, null)));
  const create = async (task, fields) => {
    const version = (await c.query(`SELECT xmin::text||':'||to_char(updated_at,'YYYY-MM-DD"T"HH24:MI:SS.US')||'Z' AS version FROM tasks WHERE id=$1`, [task])).rows[0].version;
    return f.as(() => createBrowserBotRequest(c, f.session, {
      client_operation_id: crypto.randomUUID(), connection_id: token.connectionId, operation: "create_document_draft",
      source_kind: "task", source_id: task, expected_source_version: version, ...(fields.request_mode === "overnight" ? {} : {instruction:"予算の確認"}), ...fields,
    }, {conversations:true,overnight:true}));
  };
  return {...f, contextToken:token, scopes, read, received, create};
}

test("context packs exclude protected, foreign and out-of-scope data under a live grant", {skip:!READY}, async t => {
  const f = await contextFixture(t);
  const { c, owner, other, project, scopes, received, create } = f;
  const task = await seedTask(c, owner.id, { projectId: project, title: "予算" });
  const otherTask = await seedTask(c, other.id, { title: "予算" });
  const separate = await seedProject(c, owner.id, "別のスペース");
  const ref = await seedDocument(c, owner.id, { projectId: separate, title: "添付した資料" });
  const outside = await seedDocument(c, owner.id, { projectId: separate, title: "予算 OUTSIDE" });
  const closed = await seedDocument(c, owner.id, { projectId: project, title: "予算 CLOSED" });
  await c.query("UPDATE documents SET closed_at=now() WHERE id=$1", [closed]);
  await c.query("UPDATE documents SET excerpt='予算 FOREIGN' WHERE id=$1", [f.foreign]);
  const draft = await seedDocument(c, owner.id, { projectId: project, title: "前の案" });
  await c.query("UPDATE documents SET source_task_id=$2,excerpt='原稿' WHERE id=$1", [draft, task]);
  const note = await seedMemo(c, owner.id, { projectId: project, text: "予算の条件" });
  await seedMemo(c, other.id, { projectId: project, text: "予算 SHARED", sharedWith: [owner.id] });
  await f.save({style_document_id:f.page});
  for (const invalid of [f.foreign, closed, f.sheet, "9223372036854775807"]) {
    await assert.rejects(create(task, {reference_document_ids:[ref,invalid]}), {code:"reference_unavailable"});
  }
  const operation = crypto.randomUUID();
  const request = { client_operation_id:operation, reference_document_ids:[ref],
    instruction:`予算の確認\n参考資料：[予算 OUTSIDE](/documents/${outside})  ` };
  const saved = await create(task, request);
  assert.equal((await create(task, request)).replayed, true);
  await assert.rejects(create(task, {...request, reference_document_ids:[outside]}), {code:"request_id_conflict"});
  assert.equal((await received()).items[0].instruction, `予算の確認\n\n参考資料：[添付した資料](/documents/${ref})`);
  const input = { bot_request_id: saved.id };
  const read = (args = input, grant) => f.read(args, grant);
  const pack = await read();
  assert.deepEqual(pack.items.map(x => x.kind).sort(), ["document", "draft", "memo", "style_note", "task"]);
  assert.ok(pack.items.some(x => x.id === ref && x.kind === "document"));
  assert.doesNotMatch(JSON.stringify(pack), /OUTSIDE|FOREIGN|SHARED|CLOSED/);
  assert.ok(!(await read({ ...input, include_style:false })).items.some(x => x.id === f.page && x.kind === "style_note"));
  await assert.rejects(read(input, await f.connection(owner, scopes)), {code:"target_unavailable"});
  await assert.rejects(read(input, await f.connection(other, scopes)), {code:"target_unavailable"});
  await assert.rejects(read(input, f.token));
  await assert.rejects(read({scope:{task_id:otherTask}}), {code:"target_unavailable"});
  await assert.rejects(read({scope:{task_id:task, project_id:separate}}), {code:"target_unavailable"});
  assert.doesNotMatch(JSON.stringify(await read({scope:{task_id:task}})), /添付した資料/);
  await c.query(`UPDATE documents SET protection_enabled=true,excerpt='',excerpt_ciphertext='SECRET',protection_key_version=1,protected_at=now()
    WHERE id=ANY($1::bigint[])`, [[ref, draft, f.page]]);
  await c.query(`UPDATE memos SET protection_enabled=true,protection_label='保護',memo_text='',memo_text_ciphertext='SECRET',
    protection_key_version=1,protected_at=now() WHERE id=$1`, [note]);
  assert.equal((await received()).items[0].instruction, "予算の確認");
  // Simulate a pending legacy request that still contains the title saved before protection.
  await c.query("UPDATE bot_requests SET instruction=$1 WHERE id=$2", [`予算の確認\n参考資料：[添付した資料](/documents/${ref})  `,saved.id]);
  assert.equal((await received()).items[0].instruction, "予算の確認");
  await assert.rejects(create(task, { reference_document_ids:[ref] }), {code:"reference_unavailable"});
  const safe = await read();
  assert.deepEqual(safe.items.map(x => x.kind), ["task"]);
  assert.doesNotMatch(JSON.stringify(safe), /原稿|予算の条件|SECRET|添付した資料|😀/);
  const browser = await f.as(() => queryBrowserContextPack(c, f.session, contextPackSchema.parse(input), true));
  assert.deepEqual(browser, safe);
  const unassigned = await seedTask(c, owner.id, {title: "予算"});
  await seedDocument(c, owner.id, {title: "予算 UNRELATED"});
  await seedMemo(c, owner.id, {text: "予算 UNRELATED"});
  assert.deepEqual((await read({scope:{task_id:unassigned}})).items.map(x => x.kind), ["task"]);
  await c.query("UPDATE tasks SET source_memo_text_redacted=true WHERE id=$1", [unassigned]);
  await assert.rejects(read({scope:{task_id:unassigned}}), {code:"target_unavailable"});
  await c.query("UPDATE tasks SET project_id=$2 WHERE id=$1", [task, separate]);
  await assert.rejects(read(), {code:"target_unavailable"});
});

test("an instruction copied into an overnight request cannot attach a document, even after trimming", {skip:!READY}, async t => {
  const {c, owner, create, read, received} = await contextFixture(t);
  const task = await seedTask(c, owner.id);
  const other = await seedDocument(c, owner.id, {title:"OTHER"});
  const selected = await seedDocument(c, owner.id, {title:"SELECTED"});
  const saved = await create(task, { request_mode:"overnight",
    overnight_note:`確認\n参考資料：[OTHER](/documents/${other})  `, reference_document_ids:[selected] });
  const pack = await read({bot_request_id:saved.id});
  assert.deepEqual(pack.items.filter(x => x.kind === "document").map(x=>x.id), [selected]);
  const instruction = (await received()).items[0].instruction;
  assert.match(instruction, /SELECTED/);
  assert.doesNotMatch(instruction, /OTHER/);
});

test("a redo never inherits reference lines or revives a detached draft, including after editing", {skip:!READY}, async t => {
  const f = await contextFixture(t);
  const {c, owner, create, read, received} = f;
  const task = await seedTask(c, owner.id);
  const ref = await seedDocument(c, owner.id, {title:"参考資料の題名"});
  const parent = await create(task, {reference_document_ids:[ref]});
  const draft = await seedDocument(c, owner.id, {title:"初稿"});
  // Before the task link was introduced, only the request held the original result version.
  await c.query("UPDATE documents SET excerpt='初稿の内容' WHERE id=$1", [draft]);
  await c.query(`UPDATE bot_requests r SET state='completed',result_status='draft',result_id=d.id,completed_at=clock_timestamp(),
    result_version=d.xmin::text||':'||to_char(d.updated_at,'YYYY-MM-DD"T"HH24:MI:SS.US')||'Z',
    instruction=$3 FROM documents d WHERE r.id=$1 AND d.id=$2`,
    [parent.id,draft,`確認\n参考資料：[以前の題名](/documents/${ref})  `]);
  const redo = await f.as(() => reviewBrowserBotRequest(c, f.session, parent.id,
    { decision:"redo", note:"短く", client_operation_id:crypto.randomUUID() }, {overnight:false, canNotify:()=>false}));
  const input = {bot_request_id:redo.reply.id};
  const direct = {scope:{task_id:task}};
  assert.equal((await read(input)).previous_draft.id, draft);
  assert.deepEqual((await read(input)).items.map(x => x.kind), ["task"]);
  assert.doesNotMatch((await received()).items[0].instruction, /参考資料|以前の題名|documents\//);
  assert.ok((await read(direct)).items.some(x => x.kind==="draft" && x.id===draft));
  await c.query("UPDATE documents SET source_task_id=$1,updated_at=now() WHERE id=$2", [task,draft]);
  assert.equal((await read(input)).previous_draft.id, draft);
  await c.query("UPDATE documents SET source_task_id=NULL, updated_at=now() WHERE id=$1", [draft]);
  assert.equal((await read(input)).previous_draft, null);
  await c.query("UPDATE documents SET excerpt='EDITED',updated_at=now() WHERE id=$1", [draft]);
  for (const args of [input,direct]) {
    const pack = await read(args);
    assert.equal(pack.previous_draft,null);
    assert.deepEqual(pack.items.map(x=>x.kind),["task"]);
    assert.doesNotMatch(JSON.stringify(pack),/EDITED|初稿/);
  }
});

test("regular, overnight and redo packs find the owner's terms without matching the fixed template", {skip:!READY}, async t => {
  const f = await contextFixture(t);
  const { c, owner, project, create, read } = f;
  const task = await seedTask(c, owner.id, { projectId:project, title:"予算" });
  const budget = await seedMemo(c, owner.id, { projectId:project, text:"経費の予算" });
  const expense = await seedMemo(c, owner.id, { projectId:project, text:"経費一覧" });
  const correction = await seedMemo(c, owner.id, { projectId:project, text:"交通費の精算" });
  await seedMemo(c, owner.id, { projectId:project, text:"制作" });
  const matches = async request => (await read({bot_request_id:request.id})).items
    .filter(item => item.kind === "memo").map(item => item.id).sort();
  const regular = await create(task, {instruction:"経費"});
  const overnight = await create(task, {request_mode:"overnight", overnight_note:"経費"});
  const titleOnly = await create(task, {request_mode:"overnight"});
  assert.deepEqual(await matches(regular), [budget,expense].sort());
  assert.deepEqual(await matches(overnight), await matches(regular));
  assert.deepEqual(await matches(titleOnly), [budget]);

  const draft = await seedDocument(c, owner.id, {projectId:project});
  await c.query(`UPDATE bot_requests SET state='completed',result_status='draft',result_id=$2,
    result_version='1:stamp',completed_at=clock_timestamp() WHERE id=$1`, [overnight.id,draft]);
  const redo = await f.as(() => reviewBrowserBotRequest(c, f.session, overnight.id,
    {decision:"redo", note:"交通費", client_operation_id:crypto.randomUUID()}, {overnight:true, canNotify:()=>false}));
  assert.equal(redo.reply.request_mode, "overnight");
  assert.deepEqual(await matches(redo.reply), [budget,expense,correction].sort());
});

test("ambiguous saved reference holds delivery, context and redo until the owner corrects the request", {skip:!READY}, async t => {
  const f = await contextFixture(t);
  const {c, owner, create, read, received} = f;
  const task = await seedTask(c, owner.id);
  const id = (await create(task, {include_source_text:true})).id;
  const legacy = "要約して\n参考資料：[以前の題名](/documents/42)だけ使用";
  await c.query("UPDATE bot_requests SET instruction=$2 WHERE id=$1",[id,legacy]);
  assert.deepEqual((await received()).items,[]);
  await assert.rejects(read({bot_request_id:id}),{code:"target_unavailable"});
  const draft = await seedDocument(c,owner.id);
  await c.query("UPDATE bot_requests SET state='completed',result_status='draft',result_id=$2,result_version='1:stamp',completed_at=clock_timestamp() WHERE id=$1",[id,draft]);
  const redo = () => f.as(() => reviewBrowserBotRequest(c, f.session, id,
    {decision:"redo",note:"短く",client_operation_id:crypto.randomUUID()}, {overnight:true,canNotify:()=>false}));
  await assert.rejects(redo(),{code:"reference_ambiguous"});
  assert.equal((await c.query("SELECT owner_review FROM bot_requests WHERE id=$1",[id])).rows[0].owner_review,null);
  assert.deepEqual((await received()).items,[]);
  const fixed = "要約して\n参考資料：[前稿]だけ使用";
  await create(task,{instruction:fixed});
  assert.deepEqual((await received()).items.map(item=>item.instruction),[fixed]);
});

test("semantic outbox is atomic, private, and retires derived drafts and withdrawn users", {skip:!READY}, async t => {
  const f = await contextFixture(t,true), {c,owner,project} = f;
  await c.query(file("add-content-protection-production.sql"));
  const migration = file("add-context-index-production.sql");
  await c.query(migration);
  await c.query(migration);
  const [check] = await c.query(file("verify-context-index-production.sql"));
  assert.ok(Object.values(check.rows[0]).every(v=>v===true),JSON.stringify(check.rows[0]));
  const jobs = async () => (await c.query("SELECT * FROM context_index_jobs WHERE owner_id=$1", [owner.id])).rows;
  await c.query("BEGIN");
  await seedMemo(c,owner.id,{text:"never committed"});
  assert.equal((await jobs()).length,1);
  await c.query("ROLLBACK");
  assert.equal((await jobs()).length,0);
  const memo = await seedMemo(c,owner.id,{text:"private memo",projectId:project});
  const task = await seedTask(c,owner.id,{projectId:project,title:"private task"});
  await c.query("UPDATE tasks SET source_memo_id=$2 WHERE id=$1",[task,memo]);
  const draft = await seedDocument(c,owner.id,{projectId:project,title:"private draft"});
  await c.query("UPDATE documents SET source_task_id=$2 WHERE id=$1",[draft,task]);
  assert.equal((await jobs()).filter(j=>j.action==="index").length,3);
  assert.doesNotMatch(JSON.stringify(await jobs()), /private/);
  await c.query("UPDATE memos SET protection_enabled=true,memo_text='',memo_text_ciphertext='hidden',protection_label='private',protection_key_version=1,protected_at=now() WHERE id=$1",[memo]);
  assert.deepEqual((await jobs()).map(j=>j.action),["delete","delete","delete"]);
  await c.query("UPDATE memos SET protection_enabled=false,memo_text='restored',memo_text_ciphertext=NULL,protection_label=NULL,protection_key_version=NULL,protected_at=NULL WHERE id=$1",[memo]);
  assert.equal((await jobs()).filter(j=>j.action==="index").length,3);
  for (const role of ["anon","authenticated","renote_prod_workers_reader"]) {
    await c.query("SET ROLE "+role);
    try { await assert.rejects(c.query("SELECT * FROM context_index_jobs"), {code:"42501"}); }
    finally { await c.query("RESET ROLE"); }
  }
  await f.as(async () => {
    assert.equal((await jobs()).length,0);
    await assert.rejects(c.query("UPDATE context_index_jobs SET owner_id=1"), {code:"42501"});
  });
  await c.query("INSERT INTO withdrawn_users(supabase_id,email) VALUES($1,'fixture@example.invalid')",[owner.subject]);
  assert.equal((await jobs()).filter(j=>j.action==="index").length,0);
});

const unitVector=score=>[score,Math.sqrt(1-score*score),...Array(1022).fill(0)];

// Keep the retry contracts under an unavailable direct comparison. The
// query embedding must still succeed, and ordinary indexing is unaffected.
function queryOnly(env) {
  let runs=0;
  return {...env,AI:{run:async(...args)=>{
    if (++runs>1) throw Error("comparison unavailable");
    return env.AI.run(...args);
  }}};
}

async function semanticFixture(t,{legacy=false,revisions=false}={}) {
  const f = await contextFixture(t,true), { c,owner,project } = f;
  const { dispatchContext, processContextTicket, backfillContext } = await import("../src/context-index.ts");
  await c.query(file("add-content-protection-production.sql"));
  if(revisions) await c.query(file("create-document-revisions-production.sql"));
  if(!legacy) {
    await c.query(file("add-context-index-production.sql"));
    await c.query(file("add-context-draft-versions-production.sql"));
  }
  const tickets = [], vectors = new Map(), inputs = [], deleted = [];
  const env = {
    CONTEXT_SEMANTIC_ENABLED:"true", CONTEXT_QUEUE:{send:async work => tickets.push(work)},
    AI:{run:async (_, {text}) => {
      inputs.push(...text);
      return {data:text.map(s => unitVector(s==="旅費" ? 1 : s.includes("宿泊") ? 0.97 : 0.1))};
    }},
    VECTORIZE:{
      getByIds:async ids => ids.flatMap(id=>vectors.has(id) ? [vectors.get(id)] : []),
      upsert:async rows => {for (const v of rows) vectors.set(v.id,v); return {mutationId:"ok"};},
      deleteByIds:async ids => {for (const id of ids) {vectors.delete(id);deleted.push(id);} return {mutationId:"ok"};},
      query:async () => ({matches:[...vectors.values()].map(v=>({id:v.id,score:v.values[0]}))}),
    },
  };
  const dispatch=()=>f.as(()=>dispatchContext(c,env));
  const processTicket=work=>f.as(()=>processContextTicket(c,env,work));
  const drain=async () => {
    for(let i=0;i<30;i++) {
      await dispatch();
      if(!tickets.length) return;
      while(tickets.length) await processTicket(tickets.shift());
    }
    assert.fail("index failed to drain");
  };
  const task=await seedTask(c,owner.id,{projectId:project,title:"出張の計画"});
  const token=f.contextToken;
  const args={scope:{task_id:task},query:"旅費"};
  const read=(input=args, opts=env, auth=token)=>f.as(()=>useBotConnection(c,auth,["context:read"],
    (session,client)=>queryBotContextPack(client,session,contextPackSchema.parse(input),true,opts)));
  return {...f,task,token,tickets,vectors,inputs,deleted,env,dispatch,drain,processTicket,read,
    backfill:()=>f.as(()=>backfillContext(c,1))};
}

test("context search counts only a resolved project, never all unassigned sources", {skip:!READY}, async t=>{
  const {c, owner, read} = await semanticFixture(t);
  const info = t.mock.method(console, "info", () => {});
  const task = await seedTask(c, owner.id);
  const input = {scope: {task_id: task}, query: "旅費"};
  const before = await read(input);
  await seedMemo(c, owner.id, {text: "旅費"});
  await seedDocument(c, owner.id, {title: "旅費"});
  const after = await read(input);
  assert.deepEqual(before.items.map(i => [i.kind, i.id]), [["task", task]]);
  assert.deepEqual(after, before);
  await read(); // The fixture's project has one pending task.
  const logs = info.mock.calls.map(call => JSON.parse(call.arguments[0])).filter(line => line.event === "context_search");
  assert.equal(logs.length, 3);
  assert.deepEqual(logs.map(line => line.index_not_ready), [null, null, 1]);
  for (const line of logs.slice(0, 2)) {
    assert.equal(line.index_failed, null);
    assert.equal(line.index_stale_revision, null);
    assert.equal(line.index_unindexed, null);
  }
});

test("semantic hits use current authorized paragraphs and fall back to keywords without bindings", {skip:!READY}, async t=>{
  const f=await semanticFixture(t);
  const {owner,c,project,other,env,read}=f;
  const doc=await seedDocument(c,owner.id,{projectId:project,title:"費用"});
  const outside=await seedProject(c,owner.id,"Other");
  const ref=await seedDocument(c,owner.id,{projectId:outside,title:"添付先"});
  const titleOnly=await seedDocument(c,owner.id,{projectId:project,title:"宿泊情報"});
  await c.query("UPDATE documents SET excerpt='関係のない内容' WHERE id=$1",[titleOnly]);
  const unselected=await seedDocument(c,owner.id,{projectId:outside,title:"範囲外"});
  const foreign=await seedDocument(c,other.id,{title:"他人の題名"});
  const hidden=await seedDocument(c,owner.id,{projectId:project,title:"保護した題名"});
  await c.query("UPDATE documents SET excerpt=$1 WHERE id=ANY($2::bigint[])",["📝 前置き\n宿泊施設は駅の近く\n別の段落",[doc,ref,foreign,unselected]]);
  await c.query("UPDATE documents SET protection_enabled=true,excerpt='',excerpt_ciphertext='SECRET',protection_key_version=1,protected_at=now() WHERE id=$1",[hidden]);
  await seedMemo(c,owner.id,{projectId:project,text:"旅費の申請"});
  await f.drain();
  assert.doesNotMatch(JSON.stringify(f.inputs),/保護した題名|SECRET/);
  const pack=await read();
  assert.ok(pack.items.some(i=>i.kind==="memo"));
  assert.equal(pack.items.find(i=>i.kind==="document" && i.id===titleOnly)?.excerpt,"");
  assert.equal(pack.items.find(i=>i.kind==="document" && i.id===doc)?.excerpt,"宿泊施設は駅の近く");
  assert.doesNotMatch(JSON.stringify(pack),/添付先|範囲外|他人の題名|保護した題名|前置き|別の段落|SECRET/);
  const web=await f.as(()=>queryBrowserContextPack(c,f.session,contextPackSchema.parse({scope:{task_id:f.task},query:"旅費"}),true,env));
  assert.deepEqual(web,pack);
  const fallback=await read(undefined,{});
  assert.ok(fallback.items.some(i=>i.kind==="memo"));
  assert.ok(!fallback.items.some(i=>i.id===doc && i.kind==="document"));
  assert.deepEqual(await read(undefined,{...env,AI:{run:async()=>{throw Error("private");}}}),fallback);
  const request=await f.create(f.task,{reference_document_ids:[ref]});
  const input={bot_request_id:request.id};
  const result=await read(input,env,f.token);
  assert.ok(result.items.some(i=>i.id===ref && i.kind==="document"));
  assert.doesNotMatch(JSON.stringify(result),/範囲外|他人の題名/);
  await c.query("UPDATE documents SET excerpt='宿泊 更新後の別版' WHERE id=$1",[doc]);
  const current=(await read()).items.filter(i=>i.kind==="document" && i.id===doc);
  assert.deepEqual(current.map(i=>i.excerpt),["宿泊 更新後の別版"]);
  await f.drain();
  const search=env.VECTORIZE.query;
  const {client:editor}=await makeAuthzDb();
  t.after(()=>editor.release());
  env.VECTORIZE.query=async (...args)=>{
    await editor.query("UPDATE documents SET project_id=$1 WHERE id=$2",[outside,doc]);
    return search(...args);
  };
  assert.ok(!(await read()).items.some(i=>i.kind==="document" && i.id===doc));
  env.VECTORIZE.query=search;
  await c.query("UPDATE documents SET project_id=$1 WHERE id=$2",[project,doc]);
  await f.drain();
  env.VECTORIZE.query=async (...args)=>{
    await editor.query("UPDATE documents SET closed_at=clock_timestamp() WHERE id=$1",[doc]);
    return search(...args);
  };
  assert.ok(!(await read()).items.some(i=>i.kind==="document" && i.id===doc));
  let revoked=false;
  env.VECTORIZE.query=async (...args)=>{
    await editor.query("UPDATE bot_connections SET revoked_at=clock_timestamp() WHERE id=$1",[f.token.connectionId]);
    revoked=true;
    return search(...args);
  };
  await assert.rejects(f.as(()=>queryBrowserContextPack(c,f.session,contextPackSchema.parse(input),true,env)));
  assert.ok(revoked);
  await assert.rejects(read());
});

test("semantic backfill resumes at a durable cursor and stale queue messages never overwrite a newer revision", {skip:!READY}, async t=>{
  const f=await semanticFixture(t);
  const {c,owner,project,tickets,env}=f;
  assert.equal(await f.backfill(),1);
  const progress=async()=> (await c.query("SELECT last_id,until_id FROM context_index_progress WHERE kind='document'")).rows[0];
  const first=await progress();
  assert.equal(first.last_id,f.page);
  await c.query(file("add-context-index-production.sql"));
  assert.deepEqual(await progress(),first);
  assert.equal(await f.backfill(),1);
  assert.equal((await progress()).last_id,f.foreign);
  await f.drain();
  assert.equal((await progress()).last_id,first.until_id);
  assert.ok(f.inputs.some(s=>s.includes("😀")));
  const doc=await seedDocument(c,owner.id,{projectId:project,title:"送らない旧版"});
  await f.dispatch();
  const stale=tickets.shift();
  assert.deepEqual(Object.keys(stale).sort(),["lease","revision"]);
  await c.query("UPDATE documents SET title='新版',excerpt=$1 WHERE id=$2",[Array.from({length:13},(_,i)=>'宿泊 '+i).join("\n"),doc]);
  await f.drain();
  const count=f.inputs.length;
  await f.processTicket(stale);
  await f.processTicket(stale);
  assert.equal(f.inputs.length,count);
  assert.ok(!f.inputs.includes("送らない旧版"));
  const row=(await c.query("SELECT revision,position,state FROM context_index_jobs WHERE action='index' AND source_id=$1 AND kind='document'",[doc])).rows[0];
  assert.equal(row.position,14);
  assert.equal(row.state,"ready");
  assert.equal([...f.vectors.keys()].filter(k=>k.startsWith(row.revision)).length,14);
  await c.query("UPDATE documents SET protection_enabled=true,excerpt='',excerpt_ciphertext='SECRET',protection_key_version=1,protected_at=now() WHERE id=$1",[doc]);
  assert.ok(!(await f.read()).items.some(d=>d.kind==="document"&&d.id===doc));
  env.CONTEXT_SEMANTIC_ENABLED="false";
  await f.drain();
  assert.ok(![...f.vectors.keys()].some(k=>k.startsWith(row.revision)));
  await c.query("UPDATE documents SET protection_enabled=false,excerpt='再開 宿泊',excerpt_ciphertext=NULL,protection_key_version=NULL,protected_at=NULL WHERE id=$1",[doc]);
  env.CONTEXT_SEMANTIC_ENABLED="true";
  await f.drain();
  assert.ok((await f.read()).items.some(d=>d.id===doc && d.excerpt==="再開 宿泊"));
  await c.query("DELETE FROM documents WHERE id=$1",[doc]);
  await f.drain();
  assert.equal((await c.query("SELECT 1 FROM context_index_jobs WHERE source_id=$1 AND kind='document'",[doc])).rowCount,0);
});

test("semantic indexing retries bounded failures, purges unconfirmed writes and leaves only a safe failure signal", {skip:!READY}, async t=>{
  const f=await semanticFixture(t);
  const {c,owner,project,env}=f;
  await f.drain();
  const memo=await seedMemo(c,owner.id,{projectId:project,text:"private failure"});
  const upsert=env.VECTORIZE.upsert;
  env.VECTORIZE.upsert=async rows=> { await upsert(rows); throw Error("private failure"); };
  const failures=t.mock.method(console,"error",()=>{});
  const status=async()=> (await c.query("SELECT * FROM context_index_jobs WHERE kind='memo' AND source_id=$1 AND action='index'",[memo])).rows[0];
  for(let i=1;i<=5;i++){
    await c.query("UPDATE context_index_jobs SET next_at=now() WHERE kind='memo' AND source_id=$1",[memo]);
    await f.dispatch();
    const work=f.tickets.shift();
    await f.processTicket(work);
    await f.processTicket(work);
    assert.equal((await status()).attempts,i);
    assert.equal((await status()).state,i===5?"failed":"pending");
  }
  const failed=await status();
  assert.ok(failed.failed_at);
  assert.doesNotMatch(JSON.stringify(failed),/private/);
  assert.deepEqual(failures.mock.calls.map(x=>x.arguments),[[{event:"context_index.failed"}]]);
  assert.ok(f.vectors.has(failed.revision+":0"));
  await c.query("DELETE FROM memos WHERE id=$1",[memo]);
  await f.drain();
  assert.ok(!f.vectors.has(failed.revision+":0"));
});

test("semantic protection removes derived results, survives request retention and purges all versions on withdrawal", {skip:!READY}, async t=>{
  const f=await semanticFixture(t);
  const {c,owner,project}=f;
  const source=await seedDocument(c,owner.id,{projectId:project,title:"宿泊元"});
  const derived=await seedDocument(c,owner.id,{projectId:project,title:"旅費の派生案"});
  await f.review(owner,source,derived,f.token.connectionId,null);
  await f.drain();
  assert.ok((await f.read()).items.some(i=>i.id===derived && i.kind==="document"));
  await c.query("DELETE FROM bot_requests WHERE result_id=$1",[derived]);
  await c.query("UPDATE documents SET protection_enabled=true,excerpt='',excerpt_ciphertext='SECRET',protection_key_version=1,protected_at=now() WHERE id=$1",[source]);
  await c.query("UPDATE documents SET excerpt='宿泊 非公開' WHERE id=$1",[derived]);
  for(const env of [f.env,{}]) assert.doesNotMatch(JSON.stringify(await f.read(undefined,env)),/宿泊元|派生案|非公開/);
  f.inputs.length=0;
  await f.drain();
  assert.doesNotMatch(JSON.stringify(f.inputs),/宿泊元|派生案|非公開|SECRET/);
  assert.ok([...f.vectors.values()].some(v=>v.namespace==="owner-"+owner.id));
  await c.query("INSERT INTO withdrawn_users(supabase_id,email) VALUES($1,'fixture@example.invalid')",[owner.subject]);
  await f.drain();
  assert.ok(![...f.vectors.values()].some(v=>v.namespace==="owner-"+owner.id));
  assert.ok([...f.vectors.values()].some(v=>v.namespace==="owner-"+f.other.id));
  await assert.rejects(f.read());
});

test("semantic jobs ignore protected leases and never reintroduce derived tasks after protected memo deletion", {skip:!READY}, async t=>{
  const f=await semanticFixture(t);
  const {c,owner,project}=f;
  await f.drain();
  const memo=await seedMemo(c,owner.id,{projectId:project,text:"送信禁止の元メモ"});
  await c.query("UPDATE tasks SET source_memo_id=$2,title='送信禁止のタスク' WHERE id=$1",[f.task,memo]);
  const doc=await seedDocument(c,owner.id,{projectId:project,title:"送信禁止の下書き"});
  await c.query("UPDATE documents SET source_task_id=$2 WHERE id=$1",[doc,f.task]);
  await f.dispatch();
  const pending=f.tickets.splice(0);
  assert.equal(pending.length,4); // Three sources and the task's previous revision.
  await c.query(`UPDATE memos SET protection_enabled=true,memo_text='',memo_text_ciphertext=$2,
    protection_label=$3,protection_key_version=1,protected_at=now() WHERE id=$1`,[memo,"SECRET","非公開"]);
  for (const ticket of pending) await f.processTicket(ticket);
  await c.query("UPDATE tasks SET source_memo_id=NULL,source_memo_text_redacted=false WHERE source_memo_id=$1",[memo]);
  await c.query("DELETE FROM memos WHERE id=$1",[memo]);
  await c.query("UPDATE documents SET source_task_id=NULL WHERE id=$1",[doc]);
  await f.drain();
  await assert.rejects(f.read());
  const another=await seedTask(c,owner.id,{projectId:project});
  const pack=await f.read({scope:{task_id:another},query:"送信禁止"});
  assert.doesNotMatch(JSON.stringify(pack),/送信禁止の/);
  assert.doesNotMatch(JSON.stringify(f.inputs),/送信禁止の|SECRET|非公開/);
});

test("semantic jobs require a mutation receipt before marking writes ready or forgetting deletions", {skip:!READY}, async t=>{
  const f=await semanticFixture(t);
  await f.drain();
  const memo=await seedMemo(f.c,f.owner.id,{projectId:f.project,text:"宿泊"});
  const status=async()=> (await f.c.query("SELECT state,action,attempts FROM context_index_jobs WHERE kind='memo' AND source_id=$1",[memo])).rows;
  f.env.VECTORIZE.upsert=async()=>({});
  await f.drain();
  assert.deepEqual(await status(),[{state:"pending",action:"index",attempts:1}]);
  await f.c.query("DELETE FROM memos WHERE id=$1",[memo]);
  f.env.VECTORIZE.deleteByIds=async()=>null;
  await f.drain();
  assert.deepEqual(await status(),[{state:"pending",action:"delete",attempts:1}]);
});

async function completeDraft(f, requestId, title) {
  const id=await seedDocument(f.c,f.owner.id,{projectId:f.project,title});
  await f.c.query("UPDATE documents SET source_task_id=$1,excerpt=$2 WHERE id=$3",[f.task,title,id]);
  await f.c.query(`UPDATE bot_requests r SET state='completed',result_status='draft',result_id=d.id,
    completed_at=clock_timestamp(),result_version=d.xmin::text||':'||to_char(d.updated_at,'YYYY-MM-DD"T"HH24:MI:SS.US')||'Z'
    FROM documents d WHERE r.id=$1 AND d.id=$2`,[requestId,id]);
  return id;
}
const protectDoc=(c,id)=>c.query(`UPDATE documents SET protection_enabled=true,excerpt='',excerpt_ciphertext=$2,
  protection_key_version=1,protected_at=now() WHERE id=$1`,[id,"private-fixture"]);

for (const legacy of [false,true]) test("semantic redo retains previous draft through history deletion, legacy="+legacy, {skip:!READY},async t=>{
  const f=await semanticFixture(t,{legacy});
  const req=await f.create(f.task,{});
  const first=await completeDraft(f,req.id,"初稿");
  const redo=await f.as(()=>reviewBrowserBotRequest(f.c,f.session,req.id,
    {decision:"redo",note:"改稿",client_operation_id:crypto.randomUUID()},{overnight:false,canNotify:()=>false}));
  const pack=await f.read({bot_request_id:redo.reply.id});
  assert.equal(pack.previous_draft.id,first);
  const edit=await completeDraft(f,redo.reply.id,"旅費 改稿");
  if(legacy){
    // Both requests predate the migration. The old schema cannot attest to delivery.
    assert.equal((await f.c.query("SELECT to_regclass('public.context_index_links') AS links")).rows[0].links,null);
    await f.c.query(file("add-context-index-production.sql"));
  }
  await f.drain();
  await f.c.query("DELETE FROM bot_requests WHERE user_id=$1",[f.owner.id]);
  await protectDoc(f.c,first);
  await f.c.query("UPDATE documents SET excerpt='宿泊 改稿後' WHERE id=$1",[edit]);
  f.inputs.length=0;
  for(const env of [{},f.env]) assert.doesNotMatch(JSON.stringify(await f.read(undefined,env)),/改稿/);
  await f.drain();
  assert.doesNotMatch(JSON.stringify(f.inputs),/改稿/);
});

test("semantic delivered paragraphs and memos follow the result, excluding items beyond the budget", {skip:!READY},async t=>{
  const f=await semanticFixture(t);
  const {c,owner,project}=f;
  const ref=await seedDocument(c,owner.id,{projectId:project,title:"交通"});
  await c.query("UPDATE documents SET excerpt='宿泊に関する方針' WHERE id=$1",[ref]);
  const memo=await seedMemo(c,owner.id,{projectId:project,text:"宿泊の注意点"});
  const unused=await seedDocument(c,owner.id,{projectId:project,title:"対象外"});
  await f.drain();
  const req=await f.create(f.task,{});
  const pack=await f.read({bot_request_id:req.id});
  assert.ok(pack.items.some(x=>x.id===ref && x.kind==="document" && x.reason==="意味の近さ"));
  assert.ok(pack.items.some(x=>x.id===memo && x.kind==="memo"));
  assert.ok(!pack.items.some(x=>x.id===unused && x.kind==="document"));
  const result=await completeDraft(f,req.id,"旅費 派生");
  await c.query("DELETE FROM bot_requests WHERE id=$1",[req.id]);
  await protectDoc(c,unused);
  assert.match(JSON.stringify(await f.read()),/派生/);
  await protectDoc(c,ref);
  assert.doesNotMatch(JSON.stringify(await f.read(undefined,{})),/派生/);
  await c.query("UPDATE documents SET protection_enabled=false,excerpt='再開',excerpt_ciphertext=NULL,protection_key_version=NULL,protected_at=NULL WHERE id=$1",[ref]);
  assert.match(JSON.stringify(await f.read()),/派生/);
  await c.query("DELETE FROM memos WHERE id=$1",[memo]);
  f.inputs.length=0;
  await c.query("UPDATE documents SET excerpt='宿泊 派生' WHERE id=$1",[result]);
  await f.drain();
  assert.doesNotMatch(JSON.stringify([await f.read(),f.inputs]),/派生/);
});

test("semantic derived titles, counts, details, attachments and style feedback are filtered before pagination", {skip:!READY},async t=>{
  const f=await semanticFixture(t);
  const {c,owner,project}=f;
  const root=await seedDocument(c,owner.id,{projectId:project,title:"非公開の元"});
  const derived=await seedDocument(c,owner.id,{projectId:project,title:"非公開の派生"});
  await f.review(owner,root,derived,f.token.connectionId,"非公開の評価");
  await f.save({style_document_id:derived});
  const readGrant=await f.connection(owner,["documents:read","tasks:read","resume:read"]);
  const bot=fn=>f.as(()=>useBotConnection(c,readGrant,["documents:read"],s=>fn(c,s)));
  const attach=()=>f.create(f.task,{reference_document_ids:[derived]});
  await attach();
  assert.match((await f.received()).items[0].instruction,/非公開の派生/);
  await protectDoc(c,root);
  assert.doesNotMatch(JSON.stringify(await f.received()),/非公開/);
  await assert.rejects(attach(),{code:"reference_unavailable"});
  await assert.rejects(bot((db,s)=>queryBotDocument(db,s,{id:derived})),{code:"target_unavailable"});
  const list=await bot((db,s)=>queryBotDocuments(db,s,{project_id:project,status:"draft",limit:2}));
  assert.equal(list.has_more,false);
  assert.doesNotMatch(JSON.stringify(list),/非公開/);
  assert.doesNotMatch(JSON.stringify(await bot(queryBotStyleNote)),/非公開/);
  assert.equal((await f.get()).style_document,null);
  await assert.rejects(f.save({style_document_id:derived}),BotStyleTargetError);
  const memo=await seedMemo(c,owner.id,{projectId:project,text:"非公開メモ"});
  await c.query("UPDATE tasks SET source_memo_id=$2,title='非公開タスク' WHERE id=$1",[f.task,memo]);
  await c.query(`UPDATE memos SET protection_enabled=true,memo_text='',memo_text_ciphertext=$2,protection_label=$3,
    protection_key_version=1,protected_at=now() WHERE id=$1`,[memo,"private-fixture","非公開"]);
  assert.deepEqual((await bot((db,s)=>queryBotTasks(db,s,{project_id:project,limit:1}))).items,[]);
  assert.deepEqual((await bot(queryBotResumeCards)).items,[]);
  assert.deepEqual((await f.received()).items,[]);
});

for(const lost of [false,true]) test("semantic delayed upsert is swept after protection and withdrawal, lost="+lost,{skip:!READY},async t=>{
  const f=await semanticFixture(t);
  await f.drain();
  let delayed;
  const v=f.env.VECTORIZE;
  const original=v.upsert;
  v.upsert=async rows=>{delayed=rows;if(lost)throw Error("no response");return {mutationId:"accepted"};};
  const doc=await seedDocument(f.c,f.owner.id,{projectId:f.project,title:"遅延"});
  await f.drain();
  const id=delayed[0].id;
  await protectDoc(f.c,doc);
  await f.drain();
  assert.ok(f.deleted.includes(id));
  await original(delayed);
  assert.ok(f.vectors.has(id));
  if (lost) assert.equal(await deleteAccount(f.c,f.owner.subject),true);
  else await f.c.query("INSERT INTO withdrawn_users(supabase_id,email) VALUES($1,'test@example.invalid')",[f.owner.subject]);
  await f.drain();
  assert.ok(!f.vectors.has(id));
  if (lost) assert.equal((await f.c.query("SELECT FROM context_index_jobs WHERE owner_id=$1",[f.owner.id])).rowCount,0);
  assert.ok(f.deleted.filter(x=>x===id).length>=2);
});

test("semantic withdrawal pauses outgoing tickets and resumes a leased document without a new edit", {skip:!READY},async t=>{
  const f=await semanticFixture(t);
  await f.drain();
  const doc=await seedDocument(f.c,f.owner.id,{projectId:f.project,title:"宿泊を再開"});
  await f.dispatch();
  const ticket=f.tickets.shift();
  const attempt=await markWithdrawalStarted(f.c,f.owner.subject);
  await f.processTicket(ticket);
  await f.dispatch();
  assert.equal(f.tickets.length,0);
  assert.ok(!f.inputs.includes("宿泊を再開"));
  await f.c.query("DELETE FROM withdrawal_storage_cleanups WHERE supabase_id=$1 AND attempt_id=$2",[f.owner.subject,attempt]);
  await f.drain();
  assert.ok(f.inputs.includes("宿泊を再開"));
  assert.ok((await f.read()).items.some(i=>i.kind==="document" && i.id===doc));
  await markWithdrawalStarted(f.c,f.owner.subject);
  await f.c.query("INSERT INTO withdrawn_users(supabase_id,email) VALUES($1,'test@example.invalid')",[f.owner.subject]);
  await f.drain();
  assert.ok(![...f.vectors.values()].some(v=>v.namespace==="owner-"+f.owner.id));
});

test("semantic withdrawal abort between reservation and delivery never sends an untracked write", {skip:!READY},async t=>{
  const f=await semanticFixture(t);
  const {processContextTicket}=await import("../src/context-index.ts");
  await f.drain();
  await seedDocument(f.c,f.owner.id,{projectId:f.project,title:"中断直後"});
  await f.dispatch();
  const ticket=f.tickets.shift();
  const attempt=await markWithdrawalStarted(f.c,f.owner.subject);
  const {client:account}=await makeAuthzDb();
  t.after(()=>account.release());
  let resumed=false, covered=false;
  const db={query:async (sql,args)=>{
    const result=await f.c.query(sql,args);
    if (sql==="COMMIT" && !resumed) {
      await account.query("DELETE FROM withdrawal_storage_cleanups WHERE supabase_id=$1 AND attempt_id=$2",[f.owner.subject,attempt]);
      resumed=true;
    }
    return result;
  }};
  const save=f.env.VECTORIZE.upsert;
  f.env.VECTORIZE.upsert=async rows=>{
    const result=await account.query("SELECT written FROM context_index_jobs WHERE revision=$1",[ticket.revision]);
    covered=result.rows[0].written>=rows.length;
    return save(rows);
  };
  await f.as(()=>processContextTicket(db,f.env,ticket));
  await f.drain();
  assert.ok(f.inputs.includes("中断直後"));
  assert.ok(covered,"A crash during upsert must leave a committed range for deletion");
});

test("semantic hidden sources do not increase overnight delivery or queue counts", {skip:!READY},async t=>{
  const f=await semanticFixture(t);
  const {c,owner,project}=f;
  const memo=await seedMemo(c,owner.id,{projectId:project,text:"予定"});
  await c.query("UPDATE tasks SET source_memo_id=$1 WHERE id=$2",[memo,f.task]);
  await f.create(f.task,{request_mode:"overnight",overnight_note:"確認"});
  const counts=async()=>f.as(async()=>[
    (await readBrowserOvernightQueue(c,f.session)).queues.length,
    await countOvernightRequests(c,owner.subject,f.token.connectionId),
  ]);
  assert.deepEqual(await counts(),[1,1]);
  await c.query(`UPDATE memos SET protection_enabled=true,memo_text='',memo_text_ciphertext=$2,protection_label=$3,
    protection_key_version=1,protected_at=now() WHERE id=$1`,[memo,"private-fixture","非公開"]);
  assert.deepEqual(await counts(),[0,0]);
});

test("semantic deletion waits for confirmed absence and reconciles a later write without withdrawal", {skip:!READY},async t=>{
  const f=await semanticFixture(t);
  const {c,env,owner,project}=f;
  await f.drain();
  const doc=await seedDocument(c,owner.id,{projectId:project,title:"遅延"});
  const v=env.VECTORIZE, save=v.upsert, remove=v.deleteByIds;
  let delayed;
  v.upsert=async rows=>{delayed=rows;throw Error("timeout");};
  await f.drain();
  await protectDoc(c,doc);
  await f.drain();
  env.CONTEXT_SEMANTIC_ENABLED="false";
  await save(delayed);
  const recheck=async()=> {
    await c.query("UPDATE context_index_jobs SET next_at=now() WHERE revision=$1",[delayed[0].id.split(":")[0]]);
    await f.drain();
  };
  v.deleteByIds=async()=>({mutationId:"queued"});
  await recheck();
  assert.ok(f.vectors.has(delayed[0].id));
  const {rows}=await c.query("SELECT attempts FROM context_index_jobs WHERE revision=$1",[delayed[0].id.split(":")[0]]);
  assert.equal(rows[0].attempts,1);
  v.deleteByIds=remove;
  await recheck();
  assert.ok(!f.vectors.has(delayed[0].id));
});

test("semantic request receipts cover only returned items and are private to the completion trigger", {skip:!READY},async t=>{
  const f=await semanticFixture(t);
  const req=await f.create(f.task,{});
  const skipped=await seedDocument(f.c,f.owner.id,{title:"予算",projectId:f.project});
  const brief=await f.read({bot_request_id:req.id,limit:1});
  assert.deepEqual(brief.items.map(x=>x.kind),["task"]);
  assert.ok(brief.truncated);
  const receipts=await f.c.query("SELECT parent_kind,parent_id FROM context_request_sources WHERE request_id=$1",[req.id]);
  assert.deepEqual(receipts.rows,[{parent_kind:"task",parent_id:f.task}]);
  await f.as(async()=>{
    await assert.rejects(f.c.query("SELECT * FROM context_request_sources"),{code:"42501"});
    await assert.rejects(f.c.query("INSERT INTO context_request_sources VALUES($1,$2,'document',$3)",[req.id,f.other.id,skipped]),{code:"42501"});
  });
  await completeDraft(f,req.id,"旅費の計画");
  await protectDoc(f.c,skipped);
  assert.match(JSON.stringify(await f.read()),/旅費の計画/);
  assert.equal((await f.c.query("SELECT FROM context_request_sources WHERE request_id=$1",[req.id])).rowCount,0);
});

for (const overnight of [false,true]) test("semantic disabled: protected source releases capacity and never returns a conflict link, overnight="+overnight,{skip:!READY},async t=>{
  const f=await semanticFixture(t);
  f.env.CONTEXT_SEMANTIC_ENABLED="false";
  const {c,owner,project}=f;
  const memo=await seedMemo(c,owner.id,{projectId:project,text:"保護前"});
  await c.query("UPDATE tasks SET source_memo_id=$1 WHERE id=$2",[memo,f.task]);
  const options=overnight?{request_mode:"overnight",overnight_note:"確認"}:{};
  const next=await seedTask(c,owner.id,{projectId:project});
  for(let i=0;i<(overnight?10:1);i++) await f.create(f.task,options);
  await assert.rejects(f.create(next,options),{code:overnight?"overnight_queue_full":"pending_request_exists"});
  await c.query(`UPDATE memos SET protection_enabled=true,memo_text='',memo_text_ciphertext=$2,protection_label=$3,
    protection_key_version=1,protected_at=now() WHERE id=$1`,[memo,"private-fixture","保護中"]);
  const {listBrowserBotRequests}=await import("../src/bot-requests.ts");
  const history=()=>f.as(()=>listBrowserBotRequests(c,f.session,undefined,true));
  assert.deepEqual((await history()).requests,[]);
  assert.deepEqual((await f.received()).items,[]);
  const saved=await f.create(next,options);
  assert.deepEqual((await history()).requests.map(r=>r.id),[saved.id]);
  assert.deepEqual((await c.query("SELECT id FROM bot_requests WHERE state='pending' AND user_id=$1",[owner.id])).rows,[{id:saved.id}]);
  assert.equal((await c.query("SELECT FROM bot_requests WHERE state='cancelled' AND user_id=$1",[owner.id])).rowCount,overnight?10:1);
});

for(const lost of [false,true]) test("semantic confirmed removal completes without periodic rechecks, lost delete receipt="+lost,{skip:!READY},async t=>{
  const f=await semanticFixture(t);
  const doc=await seedDocument(f.c,f.owner.id,{projectId:f.project,title:"削除確認"});
  await f.drain();
  const v=f.env.VECTORIZE,remove=v.deleteByIds;
  let pending,submissions=0;
  v.deleteByIds=async ids=>{
    submissions++;
    pending=ids;
    if(lost) throw Error("lost receipt");
    return {mutationId:"accepted"};
  };
  await protectDoc(f.c,doc);
  await f.drain();
  assert.ok(pending.some(id=>f.vectors.has(id)));
  const revision=pending[0].split(":")[0];
  const before=(await f.c.query("SELECT checked_through, written, deletion_pending, uncertain FROM context_index_jobs WHERE revision=$1",[revision])).rows[0];
  assert.ok(before.checked_through===before.written && before.written>0);
  assert.equal(before.deletion_pending,!lost);
  assert.equal(before.uncertain,false);
  if (!lost) {
    // Propagation latency is not a series of failed writes. Even after five
    // polls a successful deletion must be able to finish without intervention.
    for(let i=0;i<5;i++) {
      await f.c.query("UPDATE context_index_jobs SET next_at=now() WHERE revision=$1",[revision]);
      await f.drain();
    }
  }
  assert.equal(submissions,1);
  await remove(pending);
  v.deleteByIds=remove;
  await f.c.query("UPDATE context_index_jobs SET next_at=now() WHERE revision=$1",[revision]);
  await f.drain();
  assert.equal((await f.c.query("SELECT FROM context_index_jobs WHERE revision=$1",[revision])).rowCount,0);
});

test("semantic rechecks cannot monopolize dispatch while new writes and urgent deletions are due",{skip:!READY},async t=>{
  const f=await semanticFixture(t);
  await f.drain();
  await f.c.query(`INSERT INTO context_index_jobs(owner_id,kind,source_id,action,uncertain,rechecking,reserved,next_at)
    SELECT 0,'document',0,'delete',true,true,1,now()-interval '1 hour' FROM generate_series(1,992)`);
  await f.c.query(`INSERT INTO context_index_jobs(owner_id,kind,source_id,action,reserved)
    SELECT 0,'document',0,'delete',1 FROM generate_series(1,40)`);
  for (let round=0;round<32;round++) {
    const title="新規"+round;
    await seedDocument(f.c,f.owner.id,{projectId:f.project,title});
    await f.dispatch();
    const due=f.tickets.splice(0);
    const {rows}=await f.c.query("SELECT revision,action,rechecking FROM context_index_jobs WHERE revision=ANY($1::uuid[])",[due.map(x=>x.revision)]);
    assert.ok(rows.length<=32);
    assert.equal(rows.filter(r=>r.rechecking).length,8);
    if (round===0) {
      assert.equal(rows.length,32);
      assert.ok(rows.some(r=>r.action==="delete"&&!r.rechecking));
    }
    const write=rows.find(r=>r.action==="index");
    assert.ok(write);
    await f.processTicket(due.find(ticket=>ticket.revision===write.revision));
    assert.ok(f.inputs.includes(title));
    // Model successful sweeps without making hundreds of redundant mock calls.
    await f.c.query(`UPDATE context_index_jobs SET next_at=clock_timestamp()+interval '1 hour',attempts=0,lease=NULL
      WHERE revision=ANY($1::uuid[]) AND action='delete'`,[due.map(t=>t.revision)]);
  }
});

test("semantic migration frees previously hidden pending requests without cancelling visible sources",{skip:!READY},async t=>{
  const f=await contextFixture(t,true);
  const memo=await seedMemo(f.c,f.owner.id,{projectId:f.project,text:"旧資料"});
  const task=await seedTask(f.c,f.owner.id,{projectId:f.project});
  await f.c.query("UPDATE tasks SET source_memo_id=$1 WHERE id=$2",[memo,task]);
  const old=await f.create(task,{});
  const other=await seedTask(f.c,f.owner.id,{projectId:f.project});
  const live=await f.create(other,{request_mode:"overnight"});
  await f.c.query(file("add-content-protection-production.sql"));
  await f.c.query(`UPDATE memos SET protection_enabled=true,memo_text='',memo_text_ciphertext=$2,protection_label=$3,
    protection_key_version=1,protected_at=now() WHERE id=$1`,[memo,"private-fixture","保護中"]);
  await f.c.query(file("add-context-index-production.sql"));
  await f.c.query(file("add-context-index-production.sql"));
  const state=async id=>(await f.c.query("SELECT state FROM bot_requests WHERE id=$1",[id])).rows[0].state;
  assert.equal(await state(old.id),"cancelled");
  assert.equal(await state(live.id),"pending");
  assert.ok((await f.create(other,{})).id);
});

test("semantic hidden derived draft retains only the owner's receipt and never approves the task",{skip:!READY},async t=>{
  const f=await semanticFixture(t);
  const {readBrowserBotInbox}=await import("../src/bot-inbox.ts");
  const {readBrowserBotConversation,listBrowserBotRequests}=await import("../src/bot-requests.ts");
  const source=await seedDocument(f.c,f.owner.id,{projectId:f.project,title:"非公開資料"});
  const saved=await f.create(f.task,{reference_document_ids:[source]});
  assert.ok((await f.received()).items[0].instruction.includes("/documents/"+source));
  const draft=await completeDraft(f,saved.id,"非公開の結果");
  const inbox=()=>f.as(()=>readBrowserBotInbox(f.c,f.session));
  const card=(await inbox()).items[0];
  assert.equal(card.result_id,draft);
  await protectDoc(f.c,source);
  const after=await inbox();
  assert.equal(after.count,1);
  assert.equal(after.items[0].result_id,null);
  assert.equal(after.items[0].task_version,null);
  const history=await f.as(()=>listBrowserBotRequests(f.c,f.session,{source_kind:"task",source_id:f.task},true));
  const conversation=await f.as(()=>readBrowserBotConversation(f.c,f.session,saved.id));
  assert.equal(history.latest_draft_id,null);
  assert.equal(history.requests[0].result_id,null);
  assert.equal(conversation.requests[0].result_available,false);
  assert.equal(conversation.requests[0].result_text,null);
  assert.doesNotMatch(JSON.stringify([after,history,conversation]),/非公開/);
  const delivery=await f.as(()=>useBotConnection(f.c,f.token,["bot_requests:read"],(s,c)=>queryBotRequests(c,s,{view:"completed",limit:20},null)));
  assert.deepEqual(delivery.items,[]);
  const result=await f.as(()=>reviewBrowserBotRequest(f.c,f.session,saved.id,{
    decision:"accepted",client_operation_id:crypto.randomUUID(),expected_task_version:card.task_version,
  },{overnight:false,canNotify:()=>false}));
  assert.equal(result.task_update,"skipped");
  assert.equal((await inbox()).count,0);
});

for(const pending of [false,true]) test("semantic untracked legacy attachments stay protected across backfill, pending="+pending,{skip:!READY},async t=>{
  const f=await semanticFixture(t,{legacy:true});
  const ref=await seedDocument(f.c,f.owner.id,{projectId:f.project,title:"旧添付"});
  const saved=await f.create(f.task,{reference_document_ids:[ref]});
  const migrate=()=>f.c.query(file("add-context-index-production.sql"));
  if(pending) await migrate();
  const draft=await completeDraft(f,saved.id,"以前の下書き");
  await migrate();
  await migrate();
  const flag=await f.c.query("SELECT context_delivery_tracked FROM bot_requests WHERE id=$1",[saved.id]);
  assert.equal(flag.rows[0].context_delivery_tracked,false);
  await f.c.query("DELETE FROM bot_requests WHERE id=$1",[saved.id]);
  await protectDoc(f.c,ref);
  assert.equal((await f.c.query("SELECT context_document_visible($1,$2) AS visible",[f.owner.id,draft])).rows[0].visible,false);
  await f.drain();
  assert.doesNotMatch(JSON.stringify(f.inputs),/以前の下書き/);
});

test("semantic receipts combine the delivered page and pack without tracking a lookahead or duplicating sources",{skip:!READY},async t=>{
  const f=await semanticFixture(t);
  const one=await seedDocument(f.c,f.owner.id,{projectId:f.project,title:"出典1"});
  const two=await seedDocument(f.c,f.owner.id,{projectId:f.project,title:"出典2"});
  const extra=await seedMemo(f.c,f.owner.id,{projectId:f.project,text:"出張の計画 旅費の参考"});
  const request=async id=>f.create(f.task,{request_mode:"overnight",overnight_note:"旅費",reference_document_ids:[id]});
  const first=await request(one), second=await request(two);
  const read=()=>f.as(()=>useBotConnection(f.c,f.token,["bot_requests:read"],(s,c)=>
    queryBotRequests(c,s,{view:"pending",mode:"overnight",limit:1},null,{overnight:true,conversations:true})));
  for(let i=0;i<2;i++){
    const page=await read();
    assert.equal(page.has_more,true);
    assert.deepEqual(page.items.map(r=>r.id),[first.id]);
    const pack=await f.read({bot_request_id:first.id},{});
    assert.ok(pack.items.some(x=>x.kind==="memo" && x.id===extra));
  }
  const receipts=(await f.c.query("SELECT request_id,parent_kind,parent_id FROM context_request_sources WHERE owner_id=$1",[f.owner.id])).rows;
  assert.ok(!receipts.some(r=>r.request_id===second.id));
  assert.equal(receipts.filter(r=>r.parent_kind==="document"&&r.parent_id===one).length,1);
  const draft=await completeDraft(f,first.id,"参照結果");
  await f.c.query(file("add-context-index-production.sql"));
  const links=(await f.c.query("SELECT parent_kind,parent_id FROM context_index_links WHERE owner_id=$1 AND child_kind='document' AND child_id=$2",[f.owner.id,draft])).rows;
  assert.equal(links.filter(r=>r.parent_kind==="document"&&r.parent_id===one).length,1);
  assert.equal(links.filter(r=>r.parent_kind==="memo"&&r.parent_id===extra).length,1);
});

test("single semantic owner limits backfill, queue, stale deliveries and search but keeps purging", {skip:!READY}, async t=>{
  const f=await semanticFixture(t);
  const {owner,other,c,env,project,inputs,deleted,vectors,tickets}=f;
  const progress=async()=> (await c.query("SELECT * FROM context_index_progress ORDER BY kind")).rows;
  const initial=await progress();
  const allowed=await seedMemo(c,owner.id,{projectId:project,text:"宿泊施設の上限は8300円"});
  await seedMemo(c,other.id,{text:"別人のメモ"});
  const otherJobs=async()=> (await c.query("SELECT kind,source_id,attempts,state FROM context_index_jobs WHERE owner_id=$1 AND action='index' ORDER BY kind,source_id",[other.id])).rows;
  const waiting=await otherJobs();
  assert.ok(waiting.length);
  env.CONTEXT_SEMANTIC_ENABLED="owner:"+owner.id;
  await f.drain();
  assert.deepEqual(await progress(),initial);
  assert.deepEqual(await otherJobs(),waiting);
  assert.ok(inputs.includes("スタイル")); // existed before the migration
  assert.ok(!inputs.includes("別人のメモ"));
  assert.ok([...vectors.values()].every(v=>v.namespace==="owner-"+owner.id));
  assert.ok((await f.read()).items.some(i=>i.kind==="memo" && i.id===allowed && i.reason==="意味の近さ"));
  await seedMemo(c,owner.id,{projectId:project,text:"切替後の送信禁止"});
  await f.dispatch();
  assert.ok(tickets.length);
  const before=inputs.length;
  env.CONTEXT_SEMANTIC_ENABLED="owner:"+other.id;
  while(tickets.length) await f.processTicket(tickets.shift());
  assert.ok(!(await f.read()).items.some(i=>i.kind==="memo" && i.id===allowed));
  assert.equal(inputs.length,before);
  await c.query("DELETE FROM memos WHERE id=$1",[allowed]);
  await f.drain();
  assert.ok(deleted.length);
  assert.ok(!inputs.includes("切替後の送信禁止"));
  assert.ok(inputs.includes("別人のメモ"));
  env.CONTEXT_SEMANTIC_ENABLED="true";
  await f.drain();
  assert.ok(inputs.includes("切替後の送信禁止"));
  assert.ok((await progress()).every(r=>r.last_id===r.until_id));
});

test("owner-only draft and redo retrieve unattached evidence beyond lexical matches", {skip:!READY}, async t=>{
  const f=await semanticFixture(t);
  f.env.CONTEXT_SEMANTIC_ENABLED="owner:"+f.owner.id;
  const text="宿泊施設は一泊8300円まで。領収証の提出先は経理室。";
  const memo=await seedMemo(f.c,f.owner.id,{projectId:f.project,text});
  await f.drain();
  const request=await f.create(f.task,{instruction:"旅費 ホテル代の精算案内"});
  const evidence=pack=>pack.items.find(i=>i.kind==="memo" && i.id===memo);
  const initial={bot_request_id:request.id};
  const excluded={...f.env,CONTEXT_SEMANTIC_ENABLED:"owner:"+f.other.id};
  const lexical=await f.read(initial,excluded);
  assert.ok(lexical.items.some(i=>i.kind==="task" && i.id===f.task));
  assert.equal(evidence(lexical),undefined);
  const firstPack=await f.read(initial);
  assert.equal(evidence(firstPack)?.reason,"意味の近さ");
  assert.equal(evidence(firstPack)?.excerpt,text);
  const first=await completeDraft(f,request.id,"ホテル代の手続き");
  const redo=await f.as(()=>reviewBrowserBotRequest(f.c,f.session,request.id,
    {decision:"redo",note:"金額を先頭に二行で",client_operation_id:crypto.randomUUID()},
    {overnight:true,canNotify:()=>false}));
  const next=await f.read({bot_request_id:redo.reply.id});
  assert.equal(next.previous_draft?.id,first);
  assert.equal(evidence(next)?.reason,"意味の近さ");
  assert.equal(evidence(next)?.excerpt,text);
});

test("owner backfill excludes shared projects before the limit and stays idle after processing", {skip:!READY}, async t=>{
  const f=await semanticFixture(t,{legacy:true});
  const {c,owner,other,project,env,tickets,inputs,deleted}=f;
  const shared=await seedProject(c,other.id,"Shared",{memberIds:[owner.id]});
  for(let i=0;i<32;i++) await seedTask(c,owner.id,{projectId:shared,title:"対象外タスク"});
  await seedDocument(c,owner.id,{projectId:shared,title:"対象外文書"});
  await seedMemo(c,owner.id,{projectId:shared,text:"対象外メモ"});
  await seedTask(c,owner.id,{projectId:project,title:"本人タスク"});
  await seedDocument(c,owner.id,{projectId:project,title:"本人文書"});
  await seedMemo(c,owner.id,{text:"未所属メモ"});
  await c.query(file("add-context-index-production.sql"));
  env.CONTEXT_SEMANTIC_ENABLED="owner:"+owner.id;

  await f.dispatch();
  while(tickets.length) await f.processTicket(tickets.shift());
  for(const text of ["本人タスク","本人文書","未所属メモ"]) assert.ok(inputs.includes(text),text);
  await f.drain();
  const jobs=async()=> (await c.query("SELECT revision,state FROM context_index_jobs WHERE owner_id=$1 ORDER BY revision",[owner.id])).rows;
  const completed=await jobs();
  assert.ok(completed.length && completed.every(j=>j.state==="ready"));
  for(let i=0;i<6;i++) {
    await f.dispatch();
    assert.equal(tickets.length,0);
  }
  assert.deepEqual(await jobs(),completed);
  assert.equal(deleted.length,0);
  assert.ok(!inputs.some(text=>text.includes("対象外")));
});

test("automatic context skips untouched unaccepted drafts from other tasks before limiting results", {skip:!READY}, async t=>{
  const f=await semanticFixture(t);
  const {c,owner,project}=f;
  const other=await seedTask(c,owner.id,{projectId:project,title:"別件"});
  const request=await f.create(other,{});
  const unrelated=await completeDraft({...f,task:other},request.id,"宿泊 旅費 別件");
  const editRequest=await f.create(other,{});
  const edited=await completeDraft({...f,task:other},editRequest.id,"別の下書き");
  await c.query("UPDATE documents SET excerpt='旅費の編集済み資料' WHERE id=$1",[edited]);
  const memo=await seedMemo(c,owner.id,{projectId:project,text:"宿泊の上限は一泊8300円"});
  await f.drain();
  const has=(pack,id)=>pack.items.some(i=>i.id===id && i.kind==="document");
  const attached=await f.create(f.task,{reference_document_ids:[unrelated]});
  assert.ok(has(await f.read({bot_request_id:attached.id}),unrelated));
  await completeDraft(f,attached.id,"元のタスクの原稿");
  const initial=await f.create(f.task,{instruction:"旅費の精算"});
  const input={bot_request_id:initial.id};
  const pack=await f.read(input);
  assert.equal(has(pack,unrelated),false);
  assert.ok(has(pack,edited));
  assert.ok((await f.read({...input,limit:3})).items.some(i=>i.id===memo && i.kind==="memo"));
  assert.ok((await f.read({scope:{task_id:other}})).items.some(i=>i.id===unrelated && i.kind==="draft"));
  await f.as(()=>reviewBrowserBotRequest(c,f.session,request.id,
    {decision:"accepted",client_operation_id:crypto.randomUUID()},{overnight:false,canNotify:()=>false}));
  assert.ok(has(await f.read(input),unrelated));
});

test("automatic context keeps the best eligible weak paraphrase without single-character noise", {skip:!READY},async t=>{
  const f=await semanticFixture(t);
  const {c,owner,project,env}=f;
  const outside=await seedProject(c,owner.id,"別のプロジェクト");
  await seedMemo(c,owner.id,{projectId:outside,text:"検索対象外"});
  await seedMemo(c,owner.id,{projectId:project,text:"参加者に送付"});
  await seedMemo(c,owner.id,{projectId:project,text:"製本体験"});
  await seedMemo(c,owner.id,{projectId:project,text:"会場案内"});
  await seedMemo(c,owner.id,{projectId:project,text:"領収証は経理へ"});
  await seedMemo(c,owner.id,{projectId:project,text:"精算の期限"});
  const scores=new Map([["検索対象外",0.99],["製本体験",0.47],["会場案内",0.49],["領収証は経理へ",0.57]]);
  env.AI.run=async (_, {text})=>({data:text.map(s=>unitVector(scores.get(s)??0.1))});
  await f.drain();
  const req=await f.create(f.task,{instruction:"ホテル代の精算、レシートの送り先"});
  const input={bot_request_id:req.id};
  const excerpts=async(opts)=> (await f.read(input,opts)).items.filter(i=>i.kind==="memo").map(i=>i.excerpt);
  assert.deepEqual(await excerpts(env),["領収証は経理へ","精算の期限"]);
  assert.deepEqual(await excerpts({}),["精算の期限"]);
  const query=env.VECTORIZE.query;
  env.VECTORIZE.query=async()=>({matches:(await query()).matches.map(m=>
    ({...m,score:m.score===0.57 ? 0.8 : m.score===0.49 ? 0.6 : m.score}))});
  assert.deepEqual(await excerpts(env),["領収証は経理へ","会場案内","精算の期限"]);
  assert.ok((await f.read({scope:{task_id:f.task},query:"送"},{})).items.some(i=>i.excerpt==="参加者に送付"));
});

test("automatic draft exclusion survives other connections and request pruning", {skip:!READY},async t=>{
  const f=await semanticFixture(t);
  const {c,owner,project,env}=f;
  const otherTask=await seedTask(c,owner.id,{projectId:project,title:"別件"});
  const old=await f.create(otherTask,{});
  const draft=await completeDraft({...f,task:otherTask},old.id,"宿泊 旅費の前案");
  const other=await f.connection(owner,f.scopes);
  const request=await f.create(f.task,{connection_id:other.connectionId,instruction:"旅費の精算"});
  const input={bot_request_id:request.id};
  const check=async()=>{
    const browser=await f.as(()=>queryBrowserContextPack(c,f.session,contextPackSchema.parse(input),true,env));
    for(const pack of [browser,await f.read(input,{},other),await f.read(input,env,other)]) {
      assert.ok(!pack.items.some(i=>i.kind==="document" && i.id===draft));
    }
    assert.equal((await c.query("SELECT FROM context_request_sources WHERE request_id=$1 AND parent_kind='document' AND parent_id=$2",[request.id,draft])).rowCount,0);
  };
  await f.drain();
  await check();
  await c.query("DELETE FROM bot_requests WHERE id=$1",[old.id]);
  await check();
  await c.query("UPDATE documents SET excerpt='旅費 編集後' WHERE id=$1",[draft]);
  assert.ok((await f.read(input,{},other)).items.some(i=>i.kind==="document" && i.id===draft));
});

test("draft markers backfill without changing documents, remain private and follow document deletion", {skip:!READY},async t=>{
  const f=await semanticFixture(t,{legacy:true});
  const {c,owner,project}=f;
  await c.query(file("add-context-index-production.sql"));
  const old=await f.create(f.task,{});
  const draft=await completeDraft(f,old.id,"宿泊 旅費 草案");
  const unrelated=await seedTask(c,owner.id,{projectId:project,title:"別件"});
  const request=await f.create(unrelated,{instruction:"旅費"});
  const input={bot_request_id:request.id};
  const absent=async()=>assert.ok(!(await f.read(input,{})).items.some(i=>i.kind==="document" && i.id===draft));
  await absent(); // pre-migration fallback
  const install=()=>c.query(file("add-context-draft-versions-production.sql"));
  await install();
  await install();
  const markers=async()=> (await c.query("SELECT document_id FROM context_unaccepted_drafts WHERE document_id=$1",[draft])).rowCount;
  assert.equal(await markers(),1);
  for (const role of roles) {
    const grants=(await c.query(`SELECT
      has_table_privilege($1,'context_unaccepted_drafts','SELECT') AS can_read,
      has_any_column_privilege($1,'context_unaccepted_drafts','INSERT,UPDATE,REFERENCES')
        OR has_table_privilege($1,'context_unaccepted_drafts','DELETE,TRIGGER,TRUNCATE')
        OR has_function_privilege($1,'track_context_draft_version()','EXECUTE') AS can_write`,[role])).rows[0];
    assert.deepEqual(grants,{can_read:role.endsWith("_writer"),can_write:false});
  }
  assert.equal(await f.as(markers),0);
  const readAs=token=>f.as(()=>useBotConnection(c,token,["context:read"],markers));
  assert.equal(await readAs(await f.connection(f.other,f.scopes)),0);
  assert.equal(await readAs(f.token),1);
  await c.query("DELETE FROM bot_requests WHERE id=$1",[old.id]);
  await install();
  await absent();
  assert.equal(await markers(),1);
  await c.query("DELETE FROM documents WHERE id=$1",[draft]);
  assert.equal(await markers(),0);
});

test("first search: a save dispatches only the committed owner's selected jobs once, before cron", {skip:!READY}, async t=>{
  const {dispatchSavedContext}=await import("../src/context-index.ts");
  const f=await semanticFixture(t);
  const {owner,other,c,project,env,tickets}=f;
  const memo=await seedMemo(c,owner.id,{projectId:project,text:"宿泊の精算"});
  const foreign=await seedMemo(c,other.id,{text:"別の人のメモ"});
  const send=()=>f.as(()=>dispatchSavedContext(c,env,owner.id,"memo",[memo,foreign]));
  env.CONTEXT_SEMANTIC_ENABLED="owner:"+other.id;
  await send();
  assert.equal(tickets.length,0);
  env.CONTEXT_SEMANTIC_ENABLED="owner:"+owner.id;
  await send();
  await send();
  assert.equal(tickets.length,1);
  assert.deepEqual(Object.keys(tickets[0]).sort(),["lease","revision"]);
  await f.dispatch();
  assert.equal(tickets.filter(x=>x.revision===tickets[0].revision).length,1);
  await f.processTicket(tickets[0]);
  assert.deepEqual(f.inputs,["宿泊の精算"]);
  assert.equal((await c.query("SELECT attempts FROM context_index_jobs WHERE kind='memo' AND source_id=$1",[foreign])).rows[0].attempts,0);
});

test("first search: only undelivered eligible material prompts a retry until searchable", {skip:!READY},async t=>{
  const f=await semanticFixture(t);
  const {c,owner,task,project,env}=f;
  await f.drain();
  const request=await f.create(task,{instruction:"ホテル代の上限"});
  const input={bot_request_id:request.id};
  const web=()=>f.as(()=>queryBrowserContextPack(c,f.session,contextPackSchema.parse(input),true,queryOnly(env)));
  const lookup=env.VECTORIZE.query;
  const previous=await lookup();
  const outside=await seedProject(c,owner.id,"outside");
  await seedMemo(c,owner.id,{projectId:outside,text:"宿泊の上限"});
  await seedTask(c,owner.id,{projectId:project,title:"別タスク"});
  assert.equal((await f.read(input)).retry_after_seconds,undefined);
  const memo=await seedMemo(c,owner.id,{projectId:project,text:"宿泊は一泊8300円まで"});
  const pending=await f.read(input,queryOnly(f.env));
  assert.equal(pending.retry_after_seconds,30);
  assert.equal(pending.retry_reason,"index_pending");
  assert.equal(pending.items.some(i=>i.kind==="memo"),false);
  assert.equal((await f.read({scope:{task_id:task},query:"宿泊"})).retry_after_seconds,undefined);
  assert.equal((await f.read(input,{})).retry_after_seconds,undefined);
  assert.equal((await f.read({...input,limit:1})).retry_after_seconds,undefined);
  await f.drain();
  let probes=0;
  env.VECTORIZE.query=async()=>{probes++;return previous};
  const fetch=env.VECTORIZE.getByIds;
  env.VECTORIZE.getByIds=async()=>[]; // neither read path sees the write yet
  assert.equal((await web()).retry_after_seconds,30);
  env.VECTORIZE.getByIds=fetch;
  assert.equal(probes,2);
  probes=0;
  f.inputs.length=0;
  env.VECTORIZE.query=async()=>++probes===1?previous:lookup();
  const ready=await f.read(input);
  assert.equal(ready.retry_after_seconds,undefined);
  assert.ok(ready.items.some(i=>i.kind==="memo"&&i.id===memo&&i.reason==="意味の近さ"));
  assert.equal(probes,2);
  assert.equal(f.inputs.length,1);
  assert.equal((await c.query("SELECT count(*)::int n FROM context_request_sources WHERE request_id=$1 AND parent_kind='memo'",[request.id])).rows[0].n,1);
  await c.query("UPDATE memos SET protection_enabled=true,memo_text='',memo_text_ciphertext='hidden',protection_label='private',protection_key_version=1,protected_at=now() WHERE id=$1",[memo]);
  assert.equal((await web()).retry_after_seconds,undefined);
  assert.equal((await f.read(input)).items.some(i=>i.kind==="memo"),false);
});

test("first search: an empty probe and failed retry recheck pending material after protection", {skip:!READY},async t=>{
  const f=await semanticFixture(t);
  const projectId=await seedProject(f.c,f.owner.id,"旅程");
  const task=await seedTask(f.c,f.owner.id,{projectId,title:"旅費"});
  const input={scope:{task_id:task},query:"旅費"};
  const memo=await seedMemo(f.c,f.owner.id,{projectId,text:"宿泊費は8300円"});
  const {client:editor}=await makeAuthzDb();
  t.after(()=>editor.release());
  const info=t.mock.method(console,"info",()=>{});
  let probes=0;
  f.env.VECTORIZE.query=async()=>{
    if (++probes%2===1) return {matches:[]};
    if (probes===4) await editor.query(`UPDATE memos SET protection_enabled=true,memo_text='',
      memo_text_ciphertext='hidden',protection_label='private',protection_key_version=1,protected_at=now() WHERE id=$1`,[memo]);
    throw Error("unavailable");
  };
  const pending=await f.read(input,queryOnly(f.env));
  assert.equal(probes,2);
  assert.equal(pending.retry_after_seconds,30);
  assert.equal(JSON.parse(info.mock.calls.at(-1).arguments[0]).retry_status,"vectorize_error");
  const after=await f.as(()=>queryBrowserContextPack(f.c,f.session,contextPackSchema.parse(input),true,f.env));
  assert.equal(probes,4);
  assert.equal(after.retry_after_seconds,undefined);
  assert.ok(!after.items.some(i=>i.kind==="memo"));
});

test("first search: a match in an early batch leaves room for the final batch of the same revision", {skip:!READY},async t=>{
  const f=await semanticFixture(t);
  const projectId=await seedProject(f.c,f.owner.id,"旅程");
  const task=await seedTask(f.c,f.owner.id,{projectId,title:"旅費"});
  const amount="宿泊費は8300円";
  const memo=await seedMemo(f.c,f.owner.id,{projectId,
    text:[...Array(8).fill("前置き"),amount,"備考"].join("\n")});
  await f.drain();
  const {revision}=(await f.c.query("SELECT revision FROM context_index_jobs WHERE kind='memo' AND source_id=$1 AND state='ready'",[memo])).rows[0];
  const input={scope:{task_id:task},query:"ホテル",limit:2};
  const early={id:revision+":0",score:0.51}, late={id:revision+":8",score:0.94};
  let probes=0;
  f.env.VECTORIZE.query=async()=>({matches:++probes===2?[late]:[early]});
  const ready=await f.read(input);
  assert.equal(probes,2);
  assert.equal(ready.items.find(i=>i.kind==="memo")?.excerpt,amount);
  assert.equal(ready.retry_after_seconds,undefined);
  f.env.VECTORIZE.getByIds=async()=>[]; // the last batch is still propagating
  const partial=await f.read(input,queryOnly(f.env));
  assert.equal(probes,4);
  assert.equal(partial.items.find(i=>i.kind==="memo")?.excerpt,"前置き");
  assert.equal(partial.retry_after_seconds,30);
  assert.equal((await f.read({...input,limit:1})).retry_after_seconds,undefined);
  assert.equal(probes,5);
  f.env.VECTORIZE.query=async()=>{probes++;return {matches:[early,{...late,score:0.1}]}};
  assert.equal((await f.read(input)).retry_after_seconds,undefined);
  assert.equal(probes,6);
});

async function savedContextHttp(t){
  const {createWorker}=await import("../src/index.ts");
  const {SignJWT}=await import("jose");
  const f=await semanticFixture(t,{revisions:true});
  const env={...f.env, HYPERDRIVE_WRITER:{connectionString:authzDbUrl()},
    SUPABASE_URL:"https://fixture.supabase.co",SUPABASE_JWT_SECRET:crypto.randomUUID()+crypto.randomUUID()};
  const jwt=await new SignJWT({role:"authenticated"}).setProtectedHeader({alg:"HS256"})
    .setSubject(f.owner.subject).setIssuer(env.SUPABASE_URL+"/auth/v1").setAudience("authenticated")
    .setExpirationTime("5m").sign(new TextEncoder().encode(env.SUPABASE_JWT_SECRET));
  const worker=createWorker(), background=[];
  const save=async (kind,data,key,id)=>{
    const response=await worker.fetch(new Request("https://worker.example/api/v1/"+kind+"s"+(id?"/"+id:""),{
      method:id?"PATCH":"POST",headers:{authorization:"Bearer "+jwt,"content-type":"application/json",
        ...(key?{"idempotency-key":key}:{})},body:JSON.stringify({[kind]:{...data,project_id:f.project}}),
    }), env,{waitUntil(p){background.push(p)}});
    assert.equal(response.status,id?200:201,kind);
    await Promise.all(background.splice(0));
    return (await response.json())[kind].id;
  };
  const publish=async id=>{
    const response=await worker.fetch(new Request("https://worker.example/api/v1/documents/"+id+"/publish",{
      method:"POST",headers:{authorization:"Bearer "+jwt},
    }),env,{waitUntil(p){background.push(p)}});
    assert.equal(response.status,200);
    assert.equal((await response.json()).document.publication_status,"published");
    await Promise.all(background.splice(0));
  };
  return {f,env,save,publish};
}

test("first search: publishing a new document immediately replaces the draft ticket before cron", {skip:!READY},async t=>{
  const {f,save,publish}=await savedContextHttp(t);
  const id=await save("document",{title:"精算の手順",excerpt:"宿泊費は一泊8300円まで"});
  assert.equal(f.tickets.length,1);
  const draft=f.tickets.shift();
  await publish(id);
  assert.equal(f.tickets.length,1);
  const published=f.tickets.shift();
  assert.notEqual(published.revision,draft.revision);
  await publish(id);
  assert.equal(f.tickets.length,0);
  await f.processTicket(draft);
  assert.equal(f.inputs.length,0);
  await f.processTicket(published);
  assert.ok(f.vectors.has(published.revision+":1"));
  assert.ok([...f.vectors.keys()].every(key=>key.startsWith(published.revision+":")));
  const pack=await f.read({scope:{task_id:f.task},query:"ホテル"});
  assert.deepEqual(pack.items.filter(i=>i.kind==="document").map(i=>[i.id,i.excerpt,i.reason]),
    [[id,"宿泊費は一泊8300円まで","意味の近さ"]]);
});

test("first search: committed HTTP saves wake only their own jobs; queue errors leave cron recovery", {skip:!READY},async t=>{
  const {f,env,save}=await savedContextHttp(t);
  for(const [kind,data] of [["memo",{memo_text:"宿泊費"}],["task",{title:"旅費"}],["document",{title:"明細",excerpt:"宿泊先"}]]){
    const key=kind==="document"?null:crypto.randomUUID();
    const id=await save(kind,data,key);
    if(key)assert.equal(await save(kind,data,key),id);
    assert.equal(f.tickets.length,1);
    const ticket=f.tickets.shift();
    const job=(await f.c.query("SELECT kind,source_id::text FROM context_index_jobs WHERE revision=$1",[ticket.revision])).rows[0];
    assert.deepEqual(job,{kind,source_id:id});
    await f.processTicket(ticket);
    await save(kind,kind==="memo"?{memo_text:"交通費"}:{title:"日程"},null,id);
    assert.equal(f.tickets.length,1);
    await f.processTicket(f.tickets.shift());
  }
  env.CONTEXT_QUEUE={send:async()=>{throw Error("unavailable")}};
  const id=await save("memo",{memo_text:"再開できる"});
  const failed=await f.c.query("SELECT state,lease,attempts FROM context_index_jobs WHERE kind='memo' AND source_id=$1",[id]);
  assert.deepEqual(failed.rows,[{state:"pending",lease:null,attempts:1}]);
  await f.c.query("UPDATE context_index_jobs SET next_at=now() WHERE kind='memo' AND source_id=$1",[id]);
  await f.drain();
  assert.ok(f.inputs.includes("再開できる"));
});

test("first search: a long memo advances in bounded batches without waiting for cron", {skip:!READY},async t=>{
  const {dispatchSavedContext}=await import("../src/context-index.ts");
  const f=await semanticFixture(t);
  const memo=await seedMemo(f.c,f.owner.id,{projectId:f.project,text:Array(8).fill("項目").join("\n")+"\n宿泊費"});
  await f.as(()=>dispatchSavedContext(f.c,f.env,f.owner.id,"memo",[memo]));
  const first=f.tickets.shift();
  await f.processTicket(first);
  assert.equal(f.tickets.length,1);
  const second=f.tickets.shift();
  assert.equal(second.revision,first.revision);
  assert.notEqual(second.lease,first.lease);
  await f.processTicket(first);
  await f.processTicket(second);
  assert.equal(f.inputs.length,9);
  assert.equal(f.tickets.length,0);
  assert.ok((await f.read()).items.some(i=>i.kind==="memo"&&i.id===memo&&i.excerpt==="宿泊費"));
});

test("first search: a provisional low hit can be displaced, but does not disappear on a transient empty retry", {skip:!READY},async t=>{
  const f=await semanticFixture(t);
  const add=text=>seedMemo(f.c,f.owner.id,{projectId:f.project,text});
  const old=await add("宿泊施設");
  await f.drain();
  const query=f.env.VECTORIZE.query;
  const previous=(await query()).matches.map(m=>({...m,score:m.score>0.9?0.51:m.score}));
  const latest=await add("宿泊費の目安");
  const input={scope:{task_id:f.task},limit:2,query:"ホテル"};
  let attempts=0;
  f.env.VECTORIZE.query=async()=>({matches:++attempts===1?previous:[]});
  const initial=await f.read(input,queryOnly(f.env));
  assert.equal(initial.retry_after_seconds,30);
  assert.equal(attempts,2);
  assert.ok(initial.items.some(i=>i.kind==="memo"&&i.id===old));
  await f.drain();
  attempts=0;
  f.env.VECTORIZE.query=async()=>++attempts===1?{matches:previous}:query();
  const improved=await f.read(input);
  assert.equal(improved.retry_after_seconds,undefined);
  assert.ok(improved.items.some(i=>i.kind==="memo"&&i.id===latest));
  assert.equal(improved.items.some(i=>i.kind==="memo"&&i.id===old),false);
});

for (const target of ["account","storage"]) {
  test("index busy: "+target+" contention retries the same revision with a fresh lease", {skip:!READY},async t=>{
    const f=await semanticFixture(t);
    await f.drain();
    f.inputs.length=0;
    await seedMemo(f.c,f.owner.id,{projectId:f.project,text:"旅の記録"});
    await f.dispatch();
    const first=f.tickets.shift();
    const {client:locker}=await makeAuthzDb();
    t.after(async()=>{await locker.query("ROLLBACK");locker.release()});
    await locker.query("BEGIN");
    if(target==="storage") await locker.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text,0))",["storage-upload:"+f.owner.subject]);
    else await locker.query("SELECT pg_advisory_xact_lock(hashtext($1::text))",["account:"+f.owner.subject]);
    const delays=[];
    f.env.CONTEXT_QUEUE.send=async (work,opts)=>{delays.push(opts?.delaySeconds);f.tickets.push(work)};
    const info=t.mock.method(console,"info",()=>{});
    await f.processTicket(first);
    await f.processTicket(first);
    assert.deepEqual(f.inputs,[]);
    assert.deepEqual(delays,[2]);
    const retry=f.tickets.shift();
    assert.equal(retry.revision,first.revision);
    assert.notEqual(retry.lease,first.lease);
    assert.ok(info.mock.calls.some(c=>JSON.parse(c.arguments[0]).reason===target+"_busy"));
    assert.doesNotMatch(JSON.stringify(info.mock.calls.map(c=>c.arguments)),new RegExp(first.revision+"|旅の記録"));
    if(target==="storage") {
      await f.processTicket(retry);
      await f.processTicket(f.tickets.shift());
      await f.processTicket(f.tickets.shift());
      assert.deepEqual(delays,[2,5,10]);
      assert.deepEqual(f.inputs,[]);
    }
    await locker.query("COMMIT");
    if(target==="storage") await f.drain(); // cron can reclaim the unleased revision
    else {await f.processTicket(retry);await f.processTicket(retry)}
    assert.deepEqual(f.inputs,["旅の記録"]);
  });
}

async function crowdedProject(t) {
  const f=await semanticFixture(t);
  const {c,owner,env}=f;
  const projectId=await seedProject(c,owner.id,"春の催し");
  const task=await seedTask(c,owner.id,{projectId,title:"会場の準備"});
  const instruction="レンタル料はいくらで、支払い方法は？";
  const answer="貸出料金は千円。現金を受付に持参。";
  const memo=await seedMemo(c,owner.id,{projectId,text:[...Array(8).fill("連絡事項"),answer].join("\n")});
  const noise=await seedMemo(c,owner.id,{projectId:f.project,text:Array(65).fill("別件").join("\n")});
  await seedMemo(c,f.other.id,{text:"他人の資料"});
  env.AI.run=async(_,{text})=>{
    f.inputs.push(...text);
    return {data:text.map(s=>unitVector(s===answer?0.83:s==="別件"?0.96:0.1))};
  };
  await f.drain();
  const rev=async id=>(await c.query("SELECT revision FROM context_index_jobs WHERE kind='memo' AND source_id=$1 AND state='ready'",[id])).rows[0].revision;
  const outside=await rev(noise), revision=await rev(memo);
  env.VECTORIZE.query=async()=>({matches:Array.from({length:64},(_,i)=>({id:outside+":"+i,score:0.96}))});
  f.inputs.length=0;
  env.AI.run=async(_,{text})=>{f.inputs.push(...text);return {data:text.map(s=>unitVector(s===answer?0.83:s==="連絡事項"?0.1:1))}};
  const request=await f.create(task,{instruction});
  const input={bot_request_id:request.id,include_style:false};
  const web=(options=env)=>f.as(()=>queryBrowserContextPack(c,f.session,contextPackSchema.parse(input),true,options));
  return {...f,memo,answer,instruction,revision,input,web,projectId};
}

test("scoped search: a different project occupies the global top 64, the ninth paragraph still wins", {skip:!READY},async t=>{
  const f=await crowdedProject(t);
  const {env,revision,answer,input}=f;
  const byIds=t.mock.method(env.VECTORIZE,"getByIds");
  const info=t.mock.method(console,"info",()=>{});
  const pack=await f.read(input);
  assert.deepEqual(pack.items.filter(i=>i.kind==="memo").map(i=>i.excerpt),[answer]);
  assert.equal(pack.retry_after_seconds,undefined);
  assert.equal(f.inputs.length,1);
  assert.ok(f.inputs[0].includes(f.instruction));
  assert.equal(byIds.mock.calls.length,1);
  assert.deepEqual(byIds.mock.calls[0].arguments[0].sort(),Array.from({length:9},(_,i)=>revision+":"+i));
  const event=JSON.parse(info.mock.calls.at(-1).arguments[0]);
  assert.equal(event.global_top_k_full,true);
  assert.equal(event.scoped_found,9);
  assert.equal(event.scoped_matches,1);
  assert.equal(event.scoped_below_threshold,8);
  assert.equal(event.scoped_rejected,0);
  assert.equal(event.refresh_suggested,false);
  assert.doesNotMatch(JSON.stringify(event),new RegExp(revision+"|レンタル|貸出料金"));
  await f.read({...input,limit:1});
  await f.read(input,{});
  assert.equal(byIds.mock.calls.length,1);
  await f.c.query("UPDATE context_index_jobs SET next_at=now()-interval '1 day' WHERE revision=$1",[revision]);
  assert.ok((await f.web()).items.some(i=>i.excerpt===answer));
});

test("scoped search: distinguish visibility delay beyond 90s from weak scores and service failure", {skip:!READY},async t=>{
  const f=await crowdedProject(t);
  const {env,input,c,revision}=f;
  await c.query("UPDATE context_index_jobs SET next_at=now()-interval '110 seconds' WHERE revision=$1",[revision]);
  const fetch=env.VECTORIZE.getByIds;
  env.VECTORIZE.getByIds=async()=>[];
  const waiting=await f.read(input,queryOnly(env));
  assert.equal(waiting.retry_reason,"index_propagating");
  assert.equal(waiting.retry_after_seconds,30);
  env.VECTORIZE.getByIds=async()=>{throw Error("private")};
  const fallback=await f.web(queryOnly(env));
  assert.equal(fallback.retry_reason,"index_propagating");
  assert.deepEqual(fallback.items.map(i=>i.kind),["task"]);
  env.VECTORIZE.getByIds=async ids=>(await fetch(ids)).map(row=>({...row,values:unitVector(0.44)}));
  const weak=await f.read(input);
  assert.equal(weak.retry_after_seconds,undefined);
  assert.equal(weak.items.some(i=>i.kind==="memo"),false);
  env.VECTORIZE.getByIds=async()=>[];
  await c.query("UPDATE context_index_jobs SET next_at=now()-interval '4 minutes' WHERE revision=$1",[revision]);
  assert.equal((await f.web()).retry_reason,undefined);
});

test("scoped search: a protection change during the extra lookup invalidates both excerpt and retry", {skip:!READY},async t=>{
  const f=await crowdedProject(t);
  const {client:editor}=await makeAuthzDb();
  t.after(()=>editor.release());
  const fetch=f.env.VECTORIZE.getByIds;
  let calls=0;
  f.env.VECTORIZE.getByIds=async ids=>{
    calls++;
    const rows=await fetch(ids);
    await editor.query("UPDATE memos SET protection_enabled=true,memo_text='',memo_text_ciphertext='hidden',protection_label='private',protection_key_version=1,protected_at=now() WHERE id=$1",[f.memo]);
    return rows;
  };
  for (const pack of [await f.read(f.input),await f.web()]) {
    assert.equal(pack.items.some(i=>i.kind==="memo"),false);
    assert.equal(pack.retry_after_seconds,undefined);
  }
  assert.equal(calls,1);
});

test("scoped search: a short memo passes from save to a deferred ticket, propagation and delivery", {skip:!READY},async t=>{
  const f=await semanticFixture(t);
  const {dispatchSavedContext}=await import("../src/context-index.ts");
  const {c,owner,env}=f;
  const projectId=await seedProject(c,owner.id,"備品の準備");
  const task=await seedTask(c,owner.id,{projectId,title:"イベント"});
  await f.drain();
  const text="備品の貸出料金は千円。";
  const memo=await seedMemo(c,owner.id,{projectId,text});
  await f.as(()=>dispatchSavedContext(c,env,owner.id,"memo",[memo]));
  const first=f.tickets.shift();
  const {client:locker}=await makeAuthzDb();
  t.after(async()=>{await locker.query("ROLLBACK");locker.release()});
  await locker.query("BEGIN");
  await locker.query("SELECT pg_advisory_xact_lock(hashtext($1::text))",["account:"+owner.subject]);
  await f.processTicket(first);
  await locker.query("COMMIT");
  const req=await f.create(task,{request_mode:"overnight",overnight_note:"レンタル料はいくら？"});
  const input={bot_request_id:req.id,include_style:false};
  f.inputs.length=0;
  assert.equal((await f.read(input,queryOnly(env))).retry_reason,"index_pending");
  assert.deepEqual(f.inputs,["レンタル料はいくら？\nイベント"]);
  await f.processTicket(f.tickets.shift());
  const fetch=env.VECTORIZE.getByIds;
  env.VECTORIZE.query=async()=>({matches:[]});
  env.VECTORIZE.getByIds=async()=>[];
  assert.equal((await f.read(input,queryOnly(env))).retry_reason,"index_propagating");
  env.VECTORIZE.getByIds=fetch;
  const delivered=await f.read(input);
  assert.equal(delivered.retry_reason,undefined);
  assert.equal(delivered.items.find(i=>i.kind==="memo")?.excerpt,text);
  assert.equal(f.inputs.filter(s=>s===text).length,1);
});

test("scoped search: browser excludes a memo moved to another project during lookup", {skip:!READY},async t=>{
  const f=await crowdedProject(t);
  const {client:editor}=await makeAuthzDb();
  t.after(()=>editor.release());
  const fetch=f.env.VECTORIZE.getByIds;
  let calls=0;
  f.env.VECTORIZE.getByIds=async ids=>{
    calls++;
    const rows=await fetch(ids);
    await editor.query("UPDATE memos SET project_id=$1 WHERE id=$2",[f.project,f.memo]);
    return rows;
  };
  const pack=await f.web();
  assert.equal(calls,1);
  assert.deepEqual(pack.items.map(i=>i.kind),["task"]);
  assert.equal(pack.retry_after_seconds,undefined);
});

async function freshMaterial(t,{visibleIndex=false}={}) {
  const f=await semanticFixture(t);
  const {c,owner,env}=f;
  const projectId=await seedProject(c,owner.id,"講習会");
  const task=await seedTask(c,owner.id,{projectId,title:"会場の準備"});
  const instruction="道具のレンタル料と支払い場所は？";
  const request=await f.create(task,{instruction});
  const input={bot_request_id:request.id,include_style:false};
  const calls=[];
  env.AI.run=async(_,{text})=>{
    calls.push(text);
    return {data:text.map(s=>unitVector(s.includes("レンタル")?1:s.includes("貸出")?0.86:0.1))};
  };
  if(!visibleIndex) {
    env.VECTORIZE.query=async()=>({matches:[]});
    env.VECTORIZE.getByIds=async()=>[];
  }
  const web=()=>f.as(()=>queryBrowserContextPack(c,f.session,contextPackSchema.parse({
    scope:{task_id:task,project_id:projectId},query:instruction,include_style:false,
  }),false,env));
  return {...f,projectId,task,input,calls,web};
}

for(const count of [9,17]) {
  test("fresh material: visible first batch of a pending "+count+"-paragraph memo still supplies the first paragraph", {skip:!READY},async t=>{
    const {dispatchSavedContext}=await import("../src/context-index.ts");
    const f=await freshMaterial(t,{visibleIndex:true});
    const {c,owner,projectId,env,calls,input}=f;
    const first="貸出料金は千円。";
    const memo=await seedMemo(c,owner.id,{projectId,text:[first,...Array(count-1).fill("庭園")].join("\n")});
    await f.as(()=>dispatchSavedContext(c,env,owner.id,"memo",[memo]));
    await f.processTicket(f.tickets.shift());
    assert.equal(f.vectors.size,8);
    assert.deepEqual((await c.query("SELECT state,position FROM context_index_jobs WHERE kind='memo' AND source_id=$1",[memo])).rows,
      [{state:"pending",position:8}]);
    for(const read of [()=>f.read(input),f.web]) {
      calls.length=0;
      const pack=await read();
      assert.equal(pack.items.find(i=>i.kind==="memo"&&i.id===memo)?.excerpt,first);
      assert.equal(pack.retry_reason,count>16?"index_pending":undefined);
      assert.equal(calls[1]?.length,Math.min(count,16));
    }
    assert.equal((await c.query("SELECT FROM context_request_sources WHERE request_id=$1 AND parent_kind='memo' AND parent_id=$2",
      [input.bot_request_id,memo])).rowCount,1);
    // Once ready, the same eight visible parts are usable without resending them.
    const early=await env.VECTORIZE.query();
    await f.drain();
    env.VECTORIZE.query=async()=>early;
    env.VECTORIZE.getByIds=async()=>[];
    calls.length=0;
    const ready=await f.web();
    assert.equal(ready.items.find(i=>i.kind==="memo"&&i.id===memo)?.excerpt,first);
    assert.equal(ready.retry_reason,undefined);
    assert.equal(calls[1]?.length,count-8);
  });
}

// Exercise a real PostgreSQL statement cancellation inside the caller's
// transaction, without slowing down the ordinary searches or final recheck.
function timeOutFreshRead(t,c,before) {
  const query=c.query.bind(c);
  t.mock.method(c,"query",async(sql,...args)=>{
    if(typeof sql!=="string"||!sql.includes("j.revision=ANY($11::uuid[])"))return query(sql,...args);
    await before();
    await query("SET LOCAL statement_timeout='20ms'");
    return query("SELECT pg_sleep(0.2)");
  });
}

test("fresh material: optional SQL timeout keeps revalidated keyword matches and pending hints", {skip:!READY},async t=>{
  const f=await freshMaterial(t);
  const {c,owner,projectId,calls,input}=f;
  const memo=await seedMemo(c,owner.id,{projectId,text:"レンタル 初版"});
  await seedMemo(c,owner.id,{projectId,text:"貸出 未反映"});
  const {client:editor}=await makeAuthzDb();
  t.after(()=>editor.release());
  let changes=0;
  timeOutFreshRead(t,c,()=>editor.query("UPDATE memos SET memo_text=$2 WHERE id=$1",[memo,"レンタル 更新"+(++changes)]));
  const info=t.mock.method(console,"info",()=>{});
  const web=()=>f.as(()=>queryBrowserContextPack(c,f.session,contextPackSchema.parse(input),false,f.env));
  for(const read of [web,()=>f.read(input)]) {
    calls.length=0;
    const pack=await read();
    assert.deepEqual(pack.items.filter(i=>i.kind==="memo").map(i=>i.excerpt),["レンタル 更新"+changes]);
    assert.equal(pack.retry_reason,"index_pending");
    assert.equal(pack.retry_after_seconds,30);
    assert.equal(calls.length,1);
    assert.equal(JSON.parse(info.mock.calls.at(-1).arguments[0]).fresh_status,"source_timeout");
    assert.doesNotMatch(JSON.stringify(info.mock.calls.at(-1).arguments),/レンタル|貸出|pg_sleep/);
  }
  assert.equal(changes,2);
  assert.deepEqual((await c.query("SELECT parent_id::text FROM context_request_sources WHERE request_id=$1 AND parent_kind='memo'",
    [input.bot_request_id])).rows,[{parent_id:memo}]);
});

test("fresh material: optional SQL timeout cannot bypass cancellation or revocation", {skip:!READY},async t=>{
  const f=await freshMaterial(t);
  const {c,owner,projectId,input}=f;
  await seedMemo(c,owner.id,{projectId,text:"貸出 未反映"});
  const {client:editor}=await makeAuthzDb();
  t.after(()=>editor.release());
  const controller=new AbortController();
  timeOutFreshRead(t,c,()=>controller.signal.aborted
    ? editor.query("UPDATE bot_connections SET revoked_at=now() WHERE id=$1",[f.token.connectionId])
    : controller.abort());
  const web=signal=>f.as(()=>queryBrowserContextPack(c,f.session,contextPackSchema.parse(input),false,f.env,signal));
  await assert.rejects(web(controller.signal),{name:"AbortError"});
  await assert.rejects(web(),{code:"target_unavailable"});
  assert.equal((await c.query("SELECT FROM context_request_sources WHERE request_id=$1",[input.bot_request_id])).rowCount,0);
});

for(const state of ["pending","ready"]) {
  test("fresh material: "+state+" memo supplies paragraph nine and a short note on the first call", {skip:!READY},async t=>{
    const f=await freshMaterial(t);
    const {c,owner,projectId,input,calls}=f;
    const ninth="貸出料金は千円。現金は受付へ。",short="貸出窓口は西棟。";
    const memo=await seedMemo(c,owner.id,{projectId,text:[...Array(8).fill("🌲 庭園"),ninth].join("\r\n")});
    await seedMemo(c,owner.id,{projectId,text:short});
    await seedMemo(c,owner.id,{projectId,text:"青い花と小さな庭"});
    if(state==="ready")await f.drain();
    calls.length=0;
    const info=t.mock.method(console,"info",()=>{});
    const before=await c.query("SELECT revision,state,attempts,position FROM context_index_jobs WHERE kind='memo' AND source_id=$1",[memo]);
    assert.equal(before.rows[0].state,state);
    const pack=await f.read(input);
    assert.deepEqual(pack.items.filter(i=>i.kind==="memo").map(i=>i.excerpt).sort(),[ninth,short].sort());
    assert.equal(pack.retry_after_seconds,undefined);
    assert.equal(calls.flat().filter(s=>s.includes("レンタル")).length,1);
    assert.equal(calls.flat().filter(s=>s===ninth).length,1);
    const log=JSON.parse(info.mock.calls.at(-1).arguments[0]);
    assert.equal(log.fresh_matches,2);
    assert.equal(log.refresh_suggested,false);
    assert.doesNotMatch(JSON.stringify(log),new RegExp("貸出|庭園|レンタル|"+before.rows[0].revision));
    const web=await f.web();
    assert.ok(web.items.some(i=>i.kind==="memo"&&i.id===memo&&i.excerpt===ninth&&i.reason==="意味の近さ"));
    assert.equal(web.retry_reason,undefined);
    assert.equal((await c.query("SELECT count(*)::int n FROM context_request_sources WHERE request_id=$1 AND parent_kind='memo'",[input.bot_request_id])).rows[0].n,2);
    assert.deepEqual((await c.query("SELECT revision,state,attempts,position FROM context_index_jobs WHERE kind='memo' AND source_id=$1",[memo])).rows,before.rows);
  });
}

test("fresh material: latest page only, with project, protection, style and budget boundaries before embedding", {skip:!READY},async t=>{
  const f=await freshMaterial(t);
  const {c,owner,projectId,input,env,calls}=f;
  const page=await seedDocument(c,owner.id,{projectId,title:"備品"});
  await c.query("UPDATE documents SET excerpt='貸出 旧版' WHERE id=$1",[page]);
  await f.drain();
  calls.length=0;
  await c.query("UPDATE documents SET excerpt=$2,updated_at=now() WHERE id=$1",[page,"📝 はじめに\n貸出 新版"]);
  await seedMemo(c,owner.id,{projectId:f.project,text:"貸出 別の企画"});
  await seedMemo(c,f.other.id,{text:"貸出 別の利用者"});
  const hidden=await seedDocument(c,owner.id,{projectId,title:"貸出 非公開"});
  await c.query("UPDATE documents SET protection_enabled=true,excerpt='',excerpt_ciphertext='SECRET',protection_key_version=1,protected_at=now() WHERE id=$1",[hidden]);
  const locked=await seedMemo(c,owner.id,{projectId,text:"貸出 秘密"});
  await c.query("UPDATE memos SET protection_enabled=true,memo_text='',memo_text_ciphertext=$2,protection_label=$3,protection_key_version=1,protected_at=now() WHERE id=$1",[locked,"SECRET","秘密"]);
  const old=await seedMemo(c,owner.id,{projectId,text:"貸出 過去"});
  await c.query("UPDATE memos SET updated_at=now()-interval '2 days' WHERE id=$1",[old]);
  const style=await seedDocument(c,owner.id,{projectId,title:"貸出 文体"});
  await c.query("INSERT INTO bot_style_settings(user_id,style_document_id) VALUES($1,$2) ON CONFLICT(user_id) DO UPDATE SET style_document_id=$2",[owner.id,style]);
  await f.read(input,{...env,CONTEXT_SEMANTIC_ENABLED:"owner:"+f.other.id});
  assert.equal(calls.length,0);
  await f.read({...input,limit:1});
  assert.equal(calls.flat().length,1);
  const pack=await f.read(input);
  assert.equal(pack.items.find(i=>i.kind==="document"&&i.id===page)?.excerpt,"貸出 新版");
  assert.doesNotMatch(JSON.stringify([calls,pack]),/旧版|別の|非公開|SECRET|秘密|過去|文体/);
});

test("fresh material: a change while comparing cannot deliver the previous version or register its receipt", {skip:!READY},async t=>{
  const f=await freshMaterial(t);
  const {c,owner,projectId,env,input}=f;
  const memo=await seedMemo(c,owner.id,{projectId,text:"貸出 一時版"});
  const {client:editor}=await makeAuthzDb();
  t.after(()=>editor.release());
  const run=env.AI.run;
  let changes=0;
  env.AI.run=async(model,args)=>{
    if(args.text.includes("貸出 一時版")){
      changes++;
      await editor.query("UPDATE memos SET memo_text='新しい内容' WHERE id=$1",[memo]);
    }
    return run(model,args);
  };
  const pack=await f.read(input);
  assert.equal(changes,1);
  assert.equal(pack.items.some(i=>i.kind==="memo"),false);
  assert.equal(pack.retry_reason,"index_pending");
  assert.equal((await c.query("SELECT FROM context_request_sources WHERE request_id=$1 AND parent_kind='memo'",[input.bot_request_id])).rowCount,0);
});

test("fresh material: failed index reads still use a single query embedding and exclude weak notes", {skip:!READY},async t=>{
  const f=await freshMaterial(t);
  await seedMemo(f.c,f.owner.id,{projectId:f.projectId,text:"貸出 受付"});
  await seedMemo(f.c,f.owner.id,{projectId:f.projectId,text:"庭の花"});
  f.env.VECTORIZE.query=async()=>{throw Error("private")};
  const pack=await f.read(f.input);
  assert.deepEqual(pack.items.filter(i=>i.kind==="memo").map(i=>i.excerpt),["貸出 受付"]);
  assert.equal(pack.retry_reason,undefined);
  assert.equal(f.calls.length,2);
});

test("fresh material: a bounded comparison retains the wait for unchecked paragraphs and documents", {skip:!READY},async t=>{
  const f=await freshMaterial(t);
  for(let i=0;i<5;i++)await seedMemo(f.c,f.owner.id,{projectId:f.projectId,text:Array(20).fill("貸出 "+i).join("\n")});
  const pack=await f.read(f.input);
  assert.equal(f.calls.length,2);
  assert.equal(f.calls[1].length,16);
  assert.equal(new Set(f.calls[1]).size,4);
  assert.equal(pack.retry_reason,"index_pending");
  assert.equal(pack.items.filter(i=>i.kind==="memo").length,4);
});

test("fresh material: protection or revocation during comparison invalidates the result", {skip:!READY},async t=>{
  const f=await freshMaterial(t);
  const {client:editor}=await makeAuthzDb();
  t.after(()=>editor.release());
  const {env,input,owner,c,projectId}=f;
  const memo=await seedMemo(c,owner.id,{projectId,text:"貸出 保護前"});
  const run=env.AI.run;
  let comparisons=0;
  env.AI.run=async(model,args)=>{
    if(args.text.includes("貸出 保護前")){
      comparisons++;
      await editor.query("UPDATE memos SET protection_enabled=true,memo_text='',memo_text_ciphertext='hidden',protection_label='秘密',protection_key_version=1,protected_at=now() WHERE id=$1",[memo]);
    }
    if(args.text.includes("貸出 失効前")){
      comparisons++;
      await editor.query("UPDATE bot_connections SET revoked_at=now() WHERE id=$1",[f.token.connectionId]);
    }
    return run(model,args);
  };
  const pack=await f.web();
  assert.equal(pack.items.some(i=>i.kind==="memo"),false);
  assert.equal(pack.retry_reason,undefined);
  await seedMemo(c,owner.id,{projectId,text:"貸出 失効前"});
  await assert.rejects(f.as(()=>queryBrowserContextPack(c,f.session,contextPackSchema.parse(input),false,env)),{code:"target_unavailable"});
  assert.equal(comparisons,2);
});

test("fresh material: exhausted comparison time preserves keyword results and retry with no private logs", {skip:!READY},async t=>{
  const f=await freshMaterial(t);
  const info=t.mock.method(console,"info",()=>{});
  await seedMemo(f.c,f.owner.id,{projectId:f.projectId,text:"貸出 未反映"});
  await seedMemo(f.c,f.owner.id,{projectId:f.projectId,text:"レンタル 条件"});
  const run=f.env.AI.run;
  f.env.AI.run=async(model,args)=>args.text.includes("貸出 未反映")?new Promise(()=>{}):run(model,args);
  const pack=await f.read(f.input);
  assert.deepEqual(pack.items.filter(i=>i.kind==="memo").map(i=>i.excerpt),["レンタル 条件"]);
  assert.equal(pack.retry_reason,"index_pending");
  assert.equal(JSON.parse(info.mock.calls.at(-1).arguments[0]).fresh_status,"embedding_timeout");
  assert.doesNotMatch(JSON.stringify(info.mock.calls.map(call=>call.arguments)),/貸出|レンタル/);
});

// Observe the actual payload returned by PostgreSQL, including data that
// never appears in the pack or reaches the embedding service.
for (const [scenario,budget,prefetch,reread] of [
  ["item limit",{limit:1},0,0],
  ["task and linked draft",{limit:2},0,0],
  ["character limit",{max_chars:1},0,0],
  ["exact task budget",{max_chars:9},0,0],
  ["room after trimming",{max_chars:24},0,4],
  ["keyword hit",{},0,4],
  ["partially indexed",{},0,4],
  ["room for new sources",{},4,0],
  ["four large memos",{},4,0],
]) {
  test("MCP pending transfer: "+scenario, {skip:!READY}, async t=>{
    const f=await freshMaterial(t);
    const {c,owner,projectId,task}=f;
    const description=scenario==="room after trimming" ? "貸出窓口".padEnd(40) : "貸出窓口";
    const direct=scenario==="four large memos";
    if(!direct)await c.query("UPDATE tasks SET objective='',description=$2 WHERE id=$1",[task,description]);
    if(scenario==="task and linked draft"){
      const draft=await seedDocument(c,owner.id,{projectId});
      await c.query("UPDATE documents SET source_task_id=$2,excerpt='原稿' WHERE id=$1",[draft,task]);
    }
    for(let i=0;i<(direct?4:5);i++){
      await seedMemo(c,owner.id,{projectId,text:"貸出"+String(i).repeat(9998)});
    }
    const keyword=scenario==="keyword hit"
      ? await seedMemo(c,owner.id,{projectId,text:"レンタル 料金表"}) : null;
    if(scenario==="partially indexed"){
      const {rows}=await c.query("SELECT revision FROM context_index_jobs WHERE owner_id=$1 AND kind='memo' AND state='pending'",[owner.id]);
      f.env.VECTORIZE.query=async()=>({matches:rows.map(r=>({id:r.revision+":0",score:0.8}))});
    }
    const project=[],early=[],late=[];
    const query=c.query.bind(c);
    t.mock.method(c,"query",async(sql,...args)=>{
      const result=await query(sql,...args);
      for(const row of result.rows??[])project.push(...(row.project_sources??[]));
      if(sql.includes("AS match_rank")){
        for(const row of result.rows)early.push(...(row.pending_sources??[]));
      }
      if(sql.includes("j.revision=ANY($11::uuid[])"))late.push(...result.rows);
      return result;
    });
    const pack=await f.read({scope:{task_id:task,project_id:projectId},query:"レンタル",...budget});
    const size=rows=>[rows.length,rows.reduce((n,row)=>n+row.body.length,0)];
    assert.deepEqual({project:size(project),early:size(early),late:size(late)},
      {project:[0,0],early:[prefetch,prefetch*10000],late:[reread,reread*10000]},"rows and characters transferred");
    assert.equal(pack.items[0].id,task);
    if(!prefetch && !reread){
      assert.deepEqual(pack.items.map(item=>item.kind),scenario==="task and linked draft"?["task","draft"]:["task"]);
      assert.equal(pack.retry_after_seconds,undefined);
      assert.equal(f.calls.length,1);
    } else {
      assert.ok(pack.items.some(item=>item.kind==="memo" && item.excerpt.startsWith("貸出")));
      if(keyword)assert.ok(pack.items.some(item=>item.kind==="memo" && item.id===keyword));
    }
  });
}

test("MCP pending transfer: query and title share the 16 slots with Unicode paragraphs", {skip:!READY}, async t=>{
  const f=await freshMaterial(t);
  const {c,owner,task,projectId}=f;
  const doc=await seedDocument(c,owner.id,{projectId,title:"会場"});
  const query=c.query.bind(c);
  const counts=[];
  t.mock.method(c,"query",async(sql,...args)=>{
    const result=await query(sql,...args);
    if(sql.includes("AS project_sources"))counts.push(result.rows[0].project_sources?.length??0);
    return result;
  });
  for(const [length,extra] of [[640,false],[641,false],[640,true]]){
    const body=["🌿".repeat(length),"　","貸出",...Array(12).fill("花壇")].join("\r\n\n");
    await c.query("UPDATE documents SET excerpt=$2 WHERE id=$1",[doc,body]);
    if(extra)await seedMemo(c,owner.id,{projectId,text:"追加の段落"});
    f.calls.length=0;
    const pack=await f.read({scope:{task_id:task,project_id:projectId},query:"レンタル"});
    assert.equal(pack.items.find(i=>i.kind==="document")?.excerpt,"貸出");
    assert.equal(f.calls[0].length,length===640 && !extra?16:1);
  }
  assert.deepEqual(counts,[1,0,0]);
});

// Count actual writer round trips, including the grant and commit. Wall-clock
// thresholds in CI would mostly measure the speed of the test machine.
for (const [position,ready] of [["short",true],["ninth",false],["first",false]]) {
  test("MCP latency: "+position+" paragraph resolves without redundant network reads", {skip:!READY},async t=>{
    const f=await freshMaterial(t);
    const {c,owner,projectId,task,env}=f;
    const answer="貸出は一日二千円。受付で精算する。";
    const rest=Array(8).fill("公園で苗を植えた。");
    const memo=await seedMemo(c,owner.id,{projectId,text:position==="short"?answer:
      (position==="first"?[answer,...rest]:[...rest,answer]).join("\n\n")});
    if(ready)await f.drain();
    f.calls.length=0;
    const outside=crypto.randomUUID();
    let probes=0,scoped=0;
    env.VECTORIZE.query=async()=>{
      probes++;
      return {matches:Array.from({length:64},(_,i)=>({id:outside+":"+i,score:0.91}))};
    };
    env.VECTORIZE.getByIds=async()=>{scoped++;return []};
    const query=c.query.bind(c);
    let trips=0,rankings=0;
    t.mock.method(c,"query",async(sql,...args)=>{
      if(!/^(SET ROLE|RESET ROLE)/.test(sql))trips++;
      if(sql.includes("AS match_rank"))rankings++;
      return query(sql,...args);
    });
    const pack=await f.read({scope:{task_id:task,project_id:projectId},query:"道具のレンタル料と支払い場所は？",include_style:false});
    assert.deepEqual(pack.items.map(i=>i.id),[task,memo]);
    assert.equal(pack.items[1].excerpt,answer);
    assert.equal(pack.retry_after_seconds,undefined);
    assert.equal(probes,0,"the whole project fits without a global query");
    assert.equal(rankings,1);
    assert.equal(f.calls.length,ready?2:1);
    if(!ready)assert.equal(f.calls[0].length,10,"query and nine paragraphs together");
    const maxStatements=ready?9:8;
    assert.ok(trips<=maxStatements,`expected at most ${maxStatements} DB calls, got ${trips}`);
    // A ready revision may already be readable by ID, even before global visibility.
    assert.equal(scoped,ready?1:0);
  });
}

test("MCP project: compare all recent sources once, including a weak match, without a retry", {skip:!READY},async t=>{
  const f=await freshMaterial(t);
  const {c,owner,task,projectId,env}=f;
  const memo=await seedMemo(c,owner.id,{projectId,text:"🌿\n貸出は窓口へ"});
  const doc=await seedDocument(c,owner.id,{projectId,title:"会場"});
  await c.query("UPDATE documents SET excerpt='植木' WHERE id=$1",[doc]);
  await seedMemo(c,owner.id,{projectId:f.project,text:"貸出 別の企画"});
  const global=t.mock.method(env.VECTORIZE,"query");
  const pack=await f.read({scope:{task_id:task,project_id:projectId},query:"レンタル"});
  assert.deepEqual(pack.items.map(i=>[i.kind,i.id]),[["task",task],["memo",memo]]);
  assert.equal(pack.items[1].excerpt,"貸出は窓口へ");
  assert.equal(pack.retry_after_seconds,undefined);
  assert.equal(global.mock.calls.length,0);
  assert.equal(f.calls.length,1);
  assert.equal(f.calls[0][0],"レンタル");
  assert.deepEqual(f.calls[0].slice(1).sort(),["🌿","貸出は窓口へ","会場","植木"].sort());
});

test("MCP project: a weak but complete comparison is final even without a hit", {skip:!READY},async t=>{
  const f=await freshMaterial(t);
  await seedMemo(f.c,f.owner.id,{projectId:f.projectId,text:"花壇"});
  const global=t.mock.method(f.env.VECTORIZE,"query");
  const pack=await f.read({scope:{task_id:f.task,project_id:f.projectId},query:"レンタル"});
  assert.deepEqual(pack.items.map(i=>i.kind),["task"]);
  assert.equal(pack.retry_after_seconds,undefined);
  assert.equal(global.mock.calls.length,0);
  assert.deepEqual(f.calls,[["レンタル","花壇"]]);
});

test("MCP project: complete ready IDs need neither a global query nor source embeddings", {skip:!READY},async t=>{
  const f=await freshMaterial(t,{visibleIndex:true});
  const memo=await seedMemo(f.c,f.owner.id,{projectId:f.projectId,text:"庭園\n貸出 受付"});
  await f.drain();
  f.calls.length=0;
  const global=t.mock.method(f.env.VECTORIZE,"query");
  const scoped=t.mock.method(f.env.VECTORIZE,"getByIds");
  const pack=await f.read({scope:{task_id:f.task,project_id:f.projectId},query:"レンタル"});
  assert.equal(pack.items.find(i=>i.kind==="memo"&&i.id===memo)?.excerpt,"貸出 受付");
  assert.equal(global.mock.calls.length,0);
  assert.equal(scoped.mock.calls.length,1);
  assert.deepEqual(f.calls,[["レンタル"]]);
  assert.equal(pack.retry_after_seconds,undefined);
});

test("MCP project: missing ready parts still need a lookup if their comparison fails", {skip:!READY},async t=>{
  const f=await freshMaterial(t);
  const {c,owner,task,projectId,env}=f;
  const memo=await seedMemo(c,owner.id,{projectId,text:"花壇\n貸出 窓口"});
  await f.drain();
  f.calls.length=0;
  const {revision}=(await c.query("SELECT revision FROM context_index_jobs WHERE kind='memo' AND source_id=$1",[memo])).rows[0];
  env.VECTORIZE.getByIds=async()=>[{id:revision+":0",namespace:"owner-"+owner.id,values:unitVector(0.1)}];
  const global=t.mock.method(env.VECTORIZE,"query",async()=>({matches:[{id:revision+":1",score:0.9}]}));
  const query=c.query.bind(c);
  t.mock.method(c,"query",async(sql,...args)=>{
    if(sql.includes("j.revision=ANY($11::uuid[])"))throw Object.assign(new Error("timeout"),{code:"57014"});
    return query(sql,...args);
  });
  const pack=await f.read({scope:{task_id:task,project_id:projectId},query:"レンタル"});
  assert.equal(pack.items.find(i=>i.id===memo && i.kind==="memo")?.excerpt,"貸出 窓口");
  assert.equal(global.mock.calls.length,1);
  assert.equal(pack.retry_after_seconds,undefined);
  assert.deepEqual(f.calls,[["レンタル"]]);
});

test("MCP project: a new memo during the comparison does not displace an already checked memo", {skip:!READY},async t=>{
  const f=await freshMaterial(t);
  const {client:editor}=await makeAuthzDb();
  t.after(()=>editor.release());
  const memo=await seedMemo(f.c,f.owner.id,{projectId:f.projectId,text:"貸出 窓口"});
  let added;
  const run=f.env.AI.run;
  f.env.AI.run=async(...args)=>{
    if(!added)added=await seedMemo(editor,f.owner.id,{projectId:f.projectId,text:"貸出 日程"});
    return run(...args);
  };
  const pack=await f.read({scope:{task_id:f.task,project_id:f.projectId},query:"レンタル"});
  assert.deepEqual(pack.items.filter(i=>i.kind==="memo").map(i=>i.id).sort(),[memo,added].sort());
  assert.deepEqual(f.calls,[["レンタル","貸出 窓口"],["貸出 日程"]]);
  assert.equal(pack.retry_after_seconds,undefined);
});

test("MCP project: invalid batch falls back without treating a missing revision as complete", {skip:!READY},async t=>{
  const f=await freshMaterial(t);
  const memo=await seedMemo(f.c,f.owner.id,{projectId:f.projectId,text:"貸出 窓口"});
  const run=f.env.AI.run;
  const ai=t.mock.method(f.env.AI,"run",(model,args)=>args.text.length>1?{data:[]}:run(model,args));
  const global=t.mock.method(f.env.VECTORIZE,"query");
  const pack=await f.read({scope:{task_id:f.task,project_id:f.projectId},query:"レンタル"});
  assert.equal(pack.items.find(i=>i.id===memo && i.kind==="memo")?.excerpt,"貸出 窓口");
  assert.equal(ai.mock.calls.length,3);
  assert.equal(global.mock.calls.length,1);
  assert.equal(pack.retry_after_seconds,undefined);
});

test("MCP project: an older competitor, an exact match or mixed states keep the global lookup", {skip:!READY},async t=>{
  const f=await freshMaterial(t);
  const {c,owner,task,projectId,env}=f;
  const old=await seedMemo(c,owner.id,{projectId,text:"貸出 窓口"});
  await f.drain();
  f.calls.length=0;
  const other=await seedMemo(c,owner.id,{projectId,text:"花壇"});
  const global=t.mock.method(env.VECTORIZE,"query");
  const read=()=>f.read({scope:{task_id:task,project_id:projectId},query:"レンタル"});
  await read();
  assert.ok(global.mock.calls.length>0);
  await c.query("UPDATE memos SET memo_text='レンタル料金' WHERE id=$1",[old]);
  global.mock.resetCalls();
  const exact=await read();
  assert.ok(global.mock.calls.length>0);
  assert.equal(exact.items.find(i=>i.kind==="memo" && i.id===old)?.reason,"文字の一致");
  await c.query("UPDATE memos SET memo_text='貸出 場所' WHERE id=$1",[old]);
  await c.query("UPDATE memos SET updated_at=now()-interval '1 day' WHERE id=$1",[other]);
  global.mock.resetCalls();
  await read();
  assert.ok(global.mock.calls.length>0);
});

test("MCP latency: ready parts outside the global top K do not need another embedding", {skip:!READY},async t=>{
  const f=await freshMaterial(t,{visibleIndex:true});
  const {c,owner,projectId,task,env}=f;
  const memo=await seedMemo(c,owner.id,{projectId,text:"貸出は窓口へ"});
  await f.drain();
  f.calls.length=0;
  const outside=crypto.randomUUID();
  env.VECTORIZE.query=async()=>({matches:Array.from({length:64},(_,i)=>({id:outside+":"+i,score:0.91}))});
  const scoped=t.mock.method(env.VECTORIZE,"getByIds");
  const pack=await f.read({scope:{task_id:task},query:"レンタル"});
  assert.deepEqual(pack.items.map(item=>item.id),[task,memo]);
  assert.equal(pack.items[1].excerpt,"貸出は窓口へ");
  assert.equal(scoped.mock.calls.length,1);
  assert.deepEqual(f.calls,[["レンタル"]]);
});

test("MCP latency: recheck the project and protection after a direct comparison", {skip:!READY},async t=>{
  const f=await freshMaterial(t);
  const {c,owner,projectId,task,env}=f;
  const {client:editor}=await makeAuthzDb();
  t.after(()=>editor.release());
  const protect=await seedMemo(c,owner.id,{projectId,text:"貸出 保護前"});
  const move=await seedMemo(c,owner.id,{projectId,text:"貸出 移動前"});
  const run=env.AI.run;
  env.AI.run=async(model,args)=>{
    if(args.text.includes("貸出 保護前")){
      await editor.query("UPDATE memos SET protection_enabled=true,memo_text='',memo_text_ciphertext='hidden',protection_label='秘密',protection_key_version=1,protected_at=now() WHERE id=$1",[protect]);
      await editor.query("UPDATE memos SET project_id=$2 WHERE id=$1",[move,f.project]);
    }
    return run(model,args);
  };
  const pack=await f.read({scope:{task_id:task,project_id:projectId},query:"レンタル"});
  assert.equal(f.calls.length,1);
  assert.deepEqual(f.calls[0].slice(1).sort(),["貸出 保護前","貸出 移動前"].sort());
  assert.deepEqual(pack.items.map(i=>i.id),[task]);
  assert.equal(pack.retry_after_seconds,undefined);
});

// Seeing part of the final batch proves the index is visible, not that
// every paragraph participated in ranking. Part numbers below are one-based.
for (const {parts,visible,answerAt,extra=false,probesExpected} of [
  {parts:17,visible:[],answerAt:17,probesExpected:2},
  {parts:18,visible:[],answerAt:18,probesExpected:2},
  {parts:18,visible:[17],answerAt:18,probesExpected:2},
  {parts:81,visible:Array.from({length:64},(_,i)=>18+i),answerAt:17,probesExpected:2},
  {parts:18,visible:[17],answerAt:18,extra:true,probesExpected:2},
  // Even a strong indexed answer doesn't prove the other parts were checked.
  {parts:18,visible:[18],answerAt:18,probesExpected:2},
  {parts:18,visible:[17,18],answerAt:18,probesExpected:1},
]) {
  const range=visible.length ? `${visible[0]}–${visible.at(-1)}` : "none";
  test(`MCP latency: ${parts} paragraphs, visible parts ${range}, extra memo=${extra}`, {skip:!READY},async t=>{
    const f=await freshMaterial(t);
    const {c,owner,projectId,task,env}=f;
    const answer="貸出 受付";
    const lines=Array(parts).fill("庭園");
    lines[0]="貸出 仮";
    lines[answerAt-1]=answer;
    const memo=await seedMemo(c,owner.id,{projectId,text:lines.join("\n")});
    if(extra)await seedMemo(c,owner.id,{projectId,text:"花壇"});
    await f.drain();
    f.calls.length=0;
    const {revision}=(await c.query("SELECT revision FROM context_index_jobs WHERE kind='memo' AND source_id=$1",[memo])).rows[0];
    const key=n=>revision+":"+(n-1);
    let probes=0,scoped=0;
    env.VECTORIZE.query=async()=>({matches:++probes===1?[]:[{id:key(answerAt),score:0.98}]});
    env.VECTORIZE.getByIds=async ids=>{
      scoped++;
      return visible.filter(n=>ids.includes(key(n))).map(n=>({
        id:key(n),namespace:"owner-"+owner.id,values:unitVector(n===answerAt?0.98:0.1),
      }));
    };
    const pack=await f.read({scope:{task_id:task},query:"レンタル"});
    assert.equal(pack.items.find(i=>i.kind==="memo"&&i.id===memo)?.excerpt,answer);
    assert.equal(probes,probesExpected);
    assert.equal(scoped,1);
    assert.equal(f.calls[1].length,16);
    assert.equal(f.calls.length,2);
    assert.equal(pack.retry_after_seconds,undefined);
  });
}

async function getMcpPack(f) {
  const {handleBotMcp}=await import("../src/bot-mcp.ts");
  const {owner,projectId,task,env}=f;
  const grant=await f.connection(owner,["context:read"]);
  const db=new URL(authzDbUrl());
  db.searchParams.set("options","-c role=renote_prod_workers_writer");
  const api={...env,MCP_CONTEXT_PACK_ENABLED:"true",MCP_PUBLIC_ORIGIN:"https://worker.example",BOT_OAUTH_ISSUER:grant.issuer,
    MCP_ENABLED:"true",MCP_READ_ENABLED:"true",MCP_DOCUMENT_READ_ENABLED:"true",MCP_DIAGNOSTICS_ENABLED:"true",
    MCP_CURSOR_SECRET:crypto.randomUUID()+crypto.randomUUID(),HYPERDRIVE_WRITER:{connectionString:db.href},
    MCP_RATE_IP:{limit:async()=>({success:true})},MCP_RATE_READ:{limit:async()=>({success:true})},
    BOT_AUTH:{verifyAccessToken:async()=>grant}};
  const request=new Request(grant.resource,{method:"POST",headers:{authorization:"Bearer fixture","content-type":"application/json",
    accept:"application/json, text/event-stream","MCP-Protocol-Version":"2025-06-18"},
    body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"get_context_pack",arguments:{
      scope:{task_id:task,project_id:projectId},query:"レンタル",include_style:false}}})});
  const response=await handleBotMcp(request,api);
  assert.equal(response.status,200);
  const raw=await response.text();
  const msg=JSON.parse(raw.startsWith("{")?raw:raw.split("\n").find(s=>s.startsWith("data:")).slice(5));
  return {pack:JSON.parse(msg.result.content[0].text),raw};
}

for (const outcome of ["error","empty","weak","protected","moved"]) {
  test("MCP pipeline: missing second part after failed comparison and global "+outcome,{skip:!READY},async t=>{
    const f=await freshMaterial(t);
    const {c,owner,projectId,task,env}=f;
    const memo=await seedMemo(c,owner.id,{projectId,text:"花壇\n貸出 窓口"});
    await f.drain();
    f.calls.length=0;
    const {revision}=(await c.query("SELECT revision FROM context_index_jobs WHERE kind='memo' AND source_id=$1",[memo])).rows[0];
    env.VECTORIZE.getByIds=async()=>[{id:revision+":0",namespace:"owner-"+owner.id,values:unitVector(0.1)}];
    const run=env.AI.run;
    const ai=t.mock.method(env.AI,"run",async(model,args)=>{
      if(args.text.includes("貸出 窓口"))throw new Error("comparison unavailable");
      return run(model,args);
    });
    const global=t.mock.method(env.VECTORIZE,"query",async()=>{
      if(outcome==="error")throw new Error("lookup unavailable");
      if(outcome==="protected")await c.query("UPDATE memos SET protection_enabled=true,memo_text='',memo_text_ciphertext='hidden',protection_label='秘密',protection_key_version=1,protected_at=now() WHERE id=$1",[memo]);
      if(outcome==="moved")await c.query("UPDATE memos SET project_id=$2 WHERE id=$1",[memo,f.project]);
      return {matches:outcome==="weak"?[{id:revision+":1",score:0.1}]:[]};
    });
    const {pack}=await getMcpPack(f);
    assert.equal(global.mock.calls.length,1);
    assert.deepEqual(ai.mock.calls.map(call=>call.arguments[1].text),[["レンタル"],["貸出 窓口"]]);
    assert.deepEqual(pack.items.map(item=>item.id),[task]);
    const retry=outcome==="error" || outcome==="empty";
    assert.equal(pack.retry_after_seconds,retry?30:undefined);
    assert.equal(pack.retry_reason,retry?"index_propagating":undefined);
  });
}

test("MCP pipeline: the HTTP handler measures the real writer transaction and returns only the allowed excerpt", {skip:!READY}, async t=>{
  const f=await freshMaterial(t);
  const {c,owner,projectId,task}=f;
  const memo=await seedMemo(c,owner.id,{projectId,text:"貸出は受付へ\n\n未採用の段落"});
  const excluded=await seedMemo(c,owner.id,{projectId,text:"保護中"});
  await c.query("UPDATE memos SET protection_enabled=true,memo_text='',memo_text_ciphertext='保護済み',protection_label='非公開',protection_key_version=1,protected_at=now() WHERE id=$1",[excluded]);
  const info=t.mock.method(console,"info",()=>{});
  const {pack,raw}=await getMcpPack(f);
  assert.deepEqual(pack.items.map(i=>i.id),[task,memo]);
  assert.equal(pack.items[1].excerpt,"貸出は受付へ");
  assert.doesNotMatch(raw,/未採用|保護|非公開|pending_sources|timing/);
  assert.doesNotMatch(JSON.stringify(f.calls),/保護|非公開/);
  const logs=info.mock.calls.map(c=>JSON.parse(c.arguments[0]));
  const [record]=logs.filter(e=>e.event==="context_pack_timing");
  assert.equal(record.outcome,"ok");
  const search=logs.find(e=>e.event==="context_search");
  assert.equal(search.project_comparison,"batch");
  assert.equal(search.vector_rows,null);
  assert.equal(search.vectorize_ms,null);
  assert.equal(search.retry_status,undefined);
  assert.deepEqual(f.calls,[["レンタル","貸出は受付へ","未採用の段落"]]);
  for(const key of ["connect","begin","lock","lock_sql","grant","anchor","counts","lookup","lookup_and_counts",
    "rank","fresh_compare","commit","close","total"]){
    assert.ok(Number.isInteger(record[key+"_ms"])&&record[key+"_ms"]>=0,key);
  }
  assert.ok(record.lookup_and_counts_ms>=Math.max(record.counts_ms,record.lookup_ms)-1);
  assert.doesNotMatch(JSON.stringify(logs),/保護|非公開|未採用|レンタル|貸出|fixture/);
});

test("MCP pipeline: a project lookup between ranking and comparison invalidates a newly protected source", {skip:!READY},async t=>{
  const f=await freshMaterial(t);
  const {c,owner,projectId,task,env}=f;
  const memo=await seedMemo(c,owner.id,{projectId,text:"貸出 未保護"});
  await f.drain();
  f.calls.length=0;
  const {client:editor}=await makeAuthzDb();
  t.after(()=>editor.release());
  let reads=0;
  env.VECTORIZE.getByIds=async()=>{
    reads++;
    await editor.query("UPDATE memos SET protection_enabled=true,memo_text='',memo_text_ciphertext='hidden',protection_label='秘密',protection_key_version=1,protected_at=now() WHERE id=$1",[memo]);
    return [];
  };
  const pack=await f.read({scope:{task_id:task,project_id:projectId},query:"レンタル"});
  assert.equal(reads,1);
  assert.deepEqual(f.calls,[["レンタル"]]);
  assert.deepEqual(pack.items.map(i=>i.kind),["task"]);
});
