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
  const create = async (task, fields, usage) => {
    const version = (await c.query(`SELECT xmin::text||':'||to_char(updated_at,'YYYY-MM-DD"T"HH24:MI:SS.US')||'Z' AS version FROM tasks WHERE id=$1`, [task])).rows[0].version;
    return f.as(() => createBrowserBotRequest(c, f.session, {
      client_operation_id: crypto.randomUUID(), connection_id: token.connectionId, operation: "create_document_draft",
      source_kind: "task", source_id: task, expected_source_version: version, ...(fields.request_mode === "overnight" ? {} : {instruction:"予算の確認"}), ...fields,
    }, {conversations:true,overnight:true,usage}));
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

async function semanticFixture(t,{legacy=false}={}) {
  const f = await contextFixture(t,true), { c,owner,project } = f;
  const { dispatchContext, processContextTicket, backfillContext } = await import("../src/context-index.ts");
  await c.query(file("add-content-protection-production.sql"));
  if(!legacy) await c.query(file("add-context-index-production.sql"));
  const tickets = [], vectors = new Map(), inputs = [], deleted = [];
  const env = {
    CONTEXT_SEMANTIC_ENABLED:"true", CONTEXT_QUEUE:{send:async work => tickets.push(work)},
    AI:{run:async (_, {text}) => {
      inputs.push(...text);
      return {data:text.map(s => Array(1024).fill(s.includes("宿泊") ? 0.97 : 0.1))};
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
  assert.ok(!(await read()).items.some(i=>i.kind==="document" && i.id===doc));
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

async function qualityFixture(t, {createRequest,enabled=true, install=true, pack=true,link=false,memo=false,redo=false,missing="",instruction="必須語：旅費\n見出しを付ける。",body="旅費を公開",change="前稿の「据え置き」を変更しない"}={}) {
  const f=await semanticFixture(t);
  const {c,owner,page,task,project}=f;
  await c.query(`GRANT INSERT(user_id,project_id,title,excerpt,source_task_id,document_type,document_kind,post_format,publication_status,generated_at,created_at,updated_at)
    ON documents TO renote_prod_workers_writer;
    GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO renote_prod_workers_writer`);
  if (install) {
    await c.query(file("add-draft-quality-production.sql"));
    await c.query(file("add-draft-quality-production.sql"));
  }
  const sent=[];
  const env={MCP_ENABLED:"true",MCP_BOT_REQUESTS_ENABLED:"true",MCP_DOCUMENT_READ_ENABLED:"true",MCP_READ_ENABLED:"true",BOT_DRAFT_CHECKS_ENABLED:enabled?"true":"false", MCP_CONTEXT_PACK_ENABLED:"true",MCP_STYLE_NOTE_ENABLED:"true",
    DRAFT_CHECK_MODEL:"mock",AI:{run:async(_,input)=>{sent.push(JSON.stringify(input));return {response:'{"sources":"attention","style":"ok"}'};}}};
  const {runBotWrite}=await import("../src/bot-writes.ts");
  const {readBrowserBotInbox}=await import("../src/bot-inbox.ts");
  const {listBrowserBotRequests,readBrowserBotConversation}=await import("../src/bot-requests.ts");
  await c.query("UPDATE documents SET excerpt=$1 WHERE id=$2",["配信しない行😀\n  旅費は未定  \nこの行も送らない",page]);
  const note=await seedDocument(c,owner.id,{projectId:project,title:"参考"});
  await c.query("UPDATE documents SET excerpt='旅費のスタイル' WHERE id=$1",[note]);
  await f.save({style_document_id:note});
  const memoId=memo?await seedMemo(c,owner.id,{projectId:project,text:"旅費の原本"}):null;
  if (missing) await c.query("UPDATE tasks SET objective='旅費' WHERE id=$1",[task]);
  let request=createRequest?await createRequest(f,instruction):await f.create(task,{instruction,...(link?{reference_document_ids:[page]}:{})});
  let previous;
  if (redo) {
    previous=await completeDraft(f,request.id,"旅費は据え置き");
    if (redo==="task") {
      const {draftCorrection}=await import("../../frontend/src/lib/bot/conversations.ts");
      const prompt=draftCorrection({instruction,state:"completed",result_href:"/documents/"+previous,
        draft_check:{state:"done",items:{length:"attention"}}});
      request=await f.create(task,{request_mode:"deadline",due_at:new Date(Date.now()+86400000).toISOString(),
        reply_to_request_id:request.id,instruction:prompt.replace(/：.*\n/u,"："+change+"\n")});
    } else {
      const review=await f.as(()=>reviewBrowserBotRequest(c,f.session,request.id,
        {decision:"redo",note:change,client_operation_id:crypto.randomUUID()},{overnight:false,canNotify:()=>false}));
      request=review.reply;
    }
  }
  const item=await f.as(()=>useBotConnection(c,f.token,["bot_requests:read"],async(s,db)=>
    (await queryBotRequests(db,s,{view:"pending",limit:20},null,{draftChecks:enabled,conversations:true})).items[0]));
  if (missing) {
    const args={bot_request_id:request.id};
    const first=await f.read({...args,limit:missing==="repeat"?10:1},env);
    assert.equal(first.items[0].kind,"task");
    if (missing==="link") {
      const second=await f.received();
      assert.ok(second.items[0].instruction.includes("/documents/"+page));
    } else {
      const {client:locker}=await makeAuthzDb();
      try {
        await locker.query("BEGIN");
        if (missing==="lock") await locker.query("SELECT FROM bot_draft_checks WHERE request_id=$1 FOR UPDATE",[request.id]);
        const second=await f.read(args,missing==="lock" || missing==="complete"?env:{});
        assert.ok(second.items.some(i=>i.id===page && i.kind!=="task"));
      } finally {await locker.query("ROLLBACK");locker.release()}
    }
  } else if(pack) await f.read({bot_request_id:request.id},env);
  const save=()=>f.as(()=>useBotConnection(c,f.token,["documents:draft:create"],(actor,db)=>runBotWrite(db,actor,"create_document_draft",
    {request_id:item.write_request_id,bot_request_id:item.id,project_id:project,title:"結果",body},
    crypto.randomUUID(),new AbortController().signal,undefined,{botRequestsEnabled:true,draftChecks:enabled})));
  const draft=await save();
  const inbox=(session=f.session,on=enabled)=>f.as(async()=>(await readBrowserBotInbox(c,session,undefined,on)).items[0]?.draft_check);
  const history=()=>f.as(async()=>(await listBrowserBotRequests(c,f.session,undefined,true,true)).requests[0]?.draft_check);
  const thread=()=>f.as(async()=>(await readBrowserBotConversation(c,f.session,item.conversation_id,true))?.requests.at(-1)?.draft_check);
  const received=(grant=f.token)=>f.as(()=>useBotConnection(c,grant,["bot_requests:read"],async(s,db)=>
    (await queryBotRequests(db,s,{view:"completed",limit:20},null,{draftChecks:true})).items[0]?.draft_check));
  const run=async(opts=env)=>{const {processDraftCheck}=await import("../src/draft-quality.ts");return f.as(()=>processDraftCheck(c,opts));};
  return {...f,env,draft,sent,save,run,inbox,history,thread,received,memoId,previous};
}

test("quality runs after commit, includes only delivered passages, checks owner, assigned connection and current versions", {skip:!READY},async t=>{
  const f=await qualityFixture(t);
  assert.equal(f.sent.length,0);
  assert.equal((await f.inbox()).state,"pending");
  assert.match(f.draft.draft_check_hint,/list_bot_requests/);
  assert.equal((await f.save()).draft_check_hint,f.draft.draft_check_hint);
  await f.run();
  await f.run();
  assert.equal(f.sent.length,1);
  assert.match(f.sent[0],/旅費は未定/);
  assert.match(f.sent[0],/旅費のスタイル/);
  assert.doesNotMatch(f.sent[0],/送らない|配信しない|必須語/);
  const check=await f.inbox();
  assert.equal(check.state,"done");
  assert.deepEqual(check.items,{required:"ok",heading:"attention",sources:"attention",style:"ok"});
  assert.deepEqual(await f.history(),check);
  assert.deepEqual(await f.thread(),check);
  assert.deepEqual(await f.received(),check);
  assert.equal(await f.inbox(undefined,false),undefined);
  assert.equal(await f.inbox({...f.session,subject:f.other.subject}),undefined);
  assert.equal(await f.received(await f.connection(f.owner,f.scopes)),undefined);
  assert.doesNotMatch(JSON.stringify((await f.c.query("SELECT * FROM bot_draft_checks")).rows),/旅費|必須語|未定/);
  await protectDoc(f.c,f.page);
  assert.equal(await f.inbox(),undefined);
  assert.equal(await f.received(),undefined);
});
test("quality never sends protected or stale data and hides revoked checks", {skip:!READY},async t=>{
  const f=await qualityFixture(t);
  await protectDoc(f.c,f.page);
  await f.run();
  assert.deepEqual(f.sent,[]);
  assert.equal(await f.inbox(),undefined);
});
test("quality outages retry within bounds, keep rule results and exclude moved drafts", {skip:!READY},async t=>{
  const f=await qualityFixture(t);
  let calls=0;
  f.env.AI.run=async()=>{calls++;throw Error("private")};
  for(let i=0;i<4;i++) {
    await f.c.query("UPDATE bot_draft_checks SET next_at=now()");
    await f.run();
    assert.equal((await f.inbox()).items.heading,"attention");
  }
  assert.ok(calls>=2 && calls<=3);
  const check=await f.history();
  assert.equal(check.items.sources,"unchecked");
  assert.equal(check.items.heading,"attention");
  await f.c.query("UPDATE documents SET project_id=NULL WHERE id=$1",[f.draft.id]);
  assert.equal(await f.history(),undefined);
});
test("quality dispatch revalidates revocation after inference before storing", {skip:!READY},async t=>{
  const f=await qualityFixture(t);
  const {client}=await makeAuthzDb();
  try {
    f.env.AI.run=async()=>{await client.query("UPDATE bot_connections SET revoked_at=now() WHERE id=$1",[f.token.connectionId]);return {response:'{"sources":"ok","style":"ok"}'};};
    await f.run();
    assert.equal(await f.history(),undefined);
    assert.deepEqual((await f.c.query("SELECT items FROM bot_draft_checks")).rows[0].items,{});
  } finally {client.release()}
});
for (const options of [{enabled:false},{install:false},{pack:false}]) test("quality does not block saving "+JSON.stringify(options),{skip:!READY},async t=>{
  const f=await qualityFixture(t,options);
  assert.equal(f.draft.status,"draft");
  assert.equal(f.sent.length,0);
  if (options.pack===false) {
    await f.run();
    assert.deepEqual((await f.inbox()).items,{required:"ok",heading:"attention"});
    assert.deepEqual(f.sent,[]);
  } else assert.equal(await f.inbox(),undefined);
});

test("quality rechecks attachments delivered only as links without sending them", {skip:!READY}, async t=>{
  const f=await qualityFixture(t,{link:true,pack:false});
  await f.c.query("UPDATE documents SET project_id=NULL WHERE id=$1",[f.page]);
  await f.run();
  assert.equal(await f.inbox(),undefined);
  assert.equal(f.sent.length,0);
});
test("quality retains rule results without the optional binding", {skip:!READY},async t=>{
  const f=await qualityFixture(t);
  await f.run({...f.env,AI:undefined});
  const check=await f.history();
  assert.deepEqual(check.items,{heading:"attention",required:"ok",sources:"unchecked",style:"unchecked"});
  await f.c.query("DELETE FROM bot_requests WHERE result_id=$1",[f.draft.id]);
  assert.equal((await f.c.query("SELECT * FROM bot_draft_checks")).rowCount,0);
});
test("quality skips protected results", {skip:!READY},async t=>{
  const f=await qualityFixture(t);
  await protectDoc(f.c,f.draft.id);
  await f.run();
  assert.equal(await f.history(),undefined);
  assert.deepEqual(f.sent,[]);
});
test("quality retries a lost lease and reports failure after the last lost attempt", {skip:!READY},async t=>{
  const f=await qualityFixture(t);
  await f.c.query("UPDATE bot_draft_checks SET attempts=3,lease=gen_random_uuid(),next_at=now()");
  await f.run();
  assert.deepEqual(await f.inbox(),{state:"failed",items:{}});
  assert.deepEqual(f.sent,[]);
});

test("quality never calls inference during withdrawal", {skip:!READY},async t=>{
  const f=await qualityFixture(t);
  await markWithdrawalStarted(f.c,f.owner.subject);
  await f.run();
  assert.deepEqual(f.sent,[]);
  assert.deepEqual((await f.c.query("SELECT items FROM bot_draft_checks")).rows[0].items,{});
});

test("quality rejects a protected memo and its derived draft before inference", {skip:!READY},async t=>{
  const f=await qualityFixture(t,{memo:true});
  assert.equal((await f.inbox()).state,"pending");
  await f.c.query(`UPDATE memos SET protection_enabled=true,memo_text='',memo_text_ciphertext=$2,
    protection_label=$3,protection_key_version=1,protected_at=now() WHERE id=$1`,[f.memoId,"private","非公開"]);
  await f.run();
  assert.deepEqual(f.sent,[]);
  assert.equal(await f.inbox(),undefined);
});
test("quality compares an actual previous passage and hides the result on later protection", {skip:!READY},async t=>{
  const f=await qualityFixture(t,{redo:true});
  await f.run();
  assert.equal((await f.inbox()).items.preserve,"attention");
  assert.match(f.sent[0],/旅費は据え置き/);
  await protectDoc(f.c,f.previous);
  assert.equal(await f.inbox(),undefined);
});
test("quality suppresses stale source versions, revoked context scope and stale drafts", {skip:!READY},async t=>{
  const f=await qualityFixture(t);
  await f.c.query("UPDATE bot_connections SET scopes=array_remove(scopes,'context:read') WHERE id=$1",[f.token.connectionId]);
  assert.equal(await f.history(),undefined);
  await f.c.query("UPDATE bot_connections SET scopes=$1 WHERE id=$2",[f.scopes,f.token.connectionId]);
  assert.equal((await f.inbox()).state,"pending");
  await f.c.query("UPDATE documents SET excerpt='変更あり' WHERE id=$1",[f.page]);
  await f.run();
  assert.deepEqual(f.sent,[]);
  assert.equal(await f.inbox(),undefined);
});

test("quality fully recorded re-delivery remains checkable after SQL reapplication",{skip:!READY},async t=>{
  const f=await qualityFixture(t,{missing:"complete",link:true});
  await f.c.query(file("add-draft-quality-production.sql"));
  await f.run();
  assert.equal(f.sent.length,1);
  assert.equal((await f.received()).state,"done");
  await protectDoc(f.c,f.page);
  for(const read of [f.received,f.inbox,f.history,f.thread]) assert.equal(await read(),undefined);
});

for(const missing of ["off","lock","repeat","link"]) test("quality incomplete receipts suppress all checks but preserve saving and acceptance "+missing,{skip:!READY},async t=>{
  const f=await qualityFixture(t,{missing,link:missing==="link"});
  assert.equal(f.draft.status,"draft");
  if (missing==="off") await f.c.query("UPDATE documents SET project_id=NULL WHERE id=$1",[f.page]);
  if (missing==="lock") await f.c.query("UPDATE documents SET excerpt='新しい版' WHERE id=$1",[f.page]);
  await f.run();
  assert.equal(f.sent.length,0);
  for(const read of [f.received,f.inbox,f.history,f.thread]) assert.equal(await read(),undefined);
  const {readBrowserBotInbox}=await import("../src/bot-inbox.ts");
  const card=(await f.as(()=>readBrowserBotInbox(f.c,f.session))).items[0];
  const result=await f.as(()=>reviewBrowserBotRequest(f.c,f.session,card.id,
    {decision:"accepted",client_operation_id:crypto.randomUUID()},{overnight:false,canNotify:()=>false}));
  assert.equal(result.decision,"accepted");
});

for(const mode of ["none","title","body","legacy","expanded"]) test("quality preserves actual task attachment through inbox and browser replies "+mode,{skip:!READY},async t=>{
  const f=await semanticFixture(t);
  const {c,task,owner}=f;
  await c.query(file("add-draft-quality-production.sql"));
  await c.query("UPDATE tasks SET description='本人だけの本文' WHERE id=$1",[task]);
  const token=await f.connection(owner,["bot_requests:read","documents:draft:create"]);
  const create=fields=>f.create(task,{connection_id:token.connectionId,...fields});
  const request=await create({include_source_text:mode!=="none",include_task_body:mode==="body"});
  if(mode==="legacy") await c.query("UPDATE bot_requests SET source_attachment=NULL WHERE id=$1",[request.id]);
  await completeDraft(f,request.id,"結果");
  const {readBrowserBotConversation}=await import("../src/bot-requests.ts");
  const history=await f.as(()=>readBrowserBotConversation(c,f.session,request.id,true));
  const expected=mode==="legacy" || mode==="expanded"?"title":mode;
  const fetch=()=>f.as(()=>useBotConnection(c,token,["bot_requests:read"],async(s,db)=>
    (await queryBotRequests(db,s,{view:"pending",limit:20},null,{conversations:true,draftChecks:true})).items[0]));
  const accepted=await f.as(()=>reviewBrowserBotRequest(c,f.session,request.id,
    {decision:"redo",note:"修正",client_operation_id:crypto.randomUUID()},{overnight:false,canNotify:()=>false}));
  const redo=await fetch();
  assert.equal(redo.id,accepted.reply.id);
  assert.equal(redo.source_snapshot,expected==="none"?null:expected==="body"?"出張の計画\n\n判断・問題・成果\n本人だけの本文":"出張の計画");
  assert.equal(history.requests[0].source_attachment,expected);
  await completeDraft(f,redo.id,"再提出");
  const browserReply=await create({request_mode:"deadline",due_at:new Date(Date.now()+86400000).toISOString(),
    reply_to_request_id:redo.id,include_source_text:true,include_task_body:true,...(mode==="expanded"?{expand_source_attachment:true}:{})});
  const repeated=await fetch();
  assert.equal(repeated.id,browserReply.id);
  assert.equal(repeated.source_snapshot,mode==="expanded"?"出張の計画\n\n判断・問題・成果\n本人だけの本文":redo.source_snapshot);
});

for (const redo of ["inbox","task"]) test("quality revised checks agree across inbox, history and MCP "+redo,{skip:!READY},async t=>{
  const f=await qualityFixture(t,{redo,pack:false,
    instruction:"10文字以内。日時：1月1日 8:30。禁止語：極秘　必須語：公開日",
    change:"文字数を40文字以内に変更。日時を1月2日 8:30に変更。",
    body:"極秘 1月2日 18:30、1月3日 8:30"});
  await f.run();
  for (const read of [f.inbox,f.history,f.thread,f.received]) {
    assert.deepEqual(await read(),{state:"done",items:{length:"ok",date:"attention",forbidden:"attention",required:"attention"}});
  }
  assert.deepEqual(f.sent,[]);
  await protectDoc(f.c,f.previous);
  for (const read of [f.inbox,f.history,f.thread,f.received]) assert.equal(await read(),undefined);
});

test("quality paired dates reach all readers without inference",{skip:!READY},async t=>{
  const f=await qualityFixture(t,{pack:false,instruction:"日時：1月2日 8:30",body:"1月2日 18:30、1月3日 8:30"});
  await f.run();
  for (const read of [f.inbox,f.history,f.thread,f.received]) assert.equal((await read()).items.date,"attention");
  assert.deepEqual(f.sent,[]);
});

for (const redo of ["inbox","task"]) for(const [example,body,expected] of [
  ["missing","会場は極秘。1月2日 9:30、1月4日 8時〜10時", {required:"attention",forbidden:"attention",date:"attention"}],
  ["wrong range","公開日と会場。1月2日 9:30、1月3日 10:30、1月4日 20時、1月5日 22時", {required:"ok",forbidden:"ok",date:"attention"}],
  ["complete","公開日と会場。1月2日 9:30、1月3日 10:30、1月4日 20時〜22時", {required:"ok",forbidden:"ok",date:"ok"}],
]) test("quality cumulative instructions across inbox, history, conversation and MCP "+redo+" "+example,{skip:!READY},async t=>{
  const f=await qualityFixture(t,{redo,body,pack:false,
    instruction:"禁止語：極秘。必須語：公開日。日時：1月2日 8:30、1月3日 10:30、1月4日 午後 8時～10時",
    change:"追加で「内密」を禁止。追加で「会場」を必ず含める。1月2日の時刻を9:30に変更。他の日程は維持"});
  assert.equal(f.draft.status,"draft");
  await f.run({...f.env,AI:undefined});
  for (const read of [f.inbox,f.history,f.thread,f.received]) {
    assert.deepEqual(await read(),{state:"done",items:expected});
  }
  assert.deepEqual(f.sent,[]);
  await protectDoc(f.c,f.previous);
  for(const read of [f.inbox,f.history,f.thread,f.received]) assert.equal(await read(),undefined);
});

for (const redo of ["inbox","task"]) for (const [example,change,body,items] of [
  ["quoted time missing","「10時」も必ず含める","新規 1月2日 10時",{required:"attention",date:"attention"}],
  ["quoted time complete","「10時」も必ず含める","新規追加 1月2日 8:30、説明会は10時",{required:"ok",date:"ok"}],
  ["extra appointment missing","1月3日 9:30も追記。元の日程は維持","新規追加 1月3日 9:30",{required:"ok",date:"attention"}],
  ["extra appointment complete","1月3日 9:30も追記。元の日程は維持","新規追加 1月2日 8:30、1月3日 9:30",{required:"ok",date:"ok"}],
  ["explicit change","日時を1月3日 9:30に変更。必須語は維持","新規追加 1月3日 9:30",{required:"ok",date:"ok"}],
  ["unclear operation","1月3日 9:30","新規追加 1月3日 9:30",{required:"ok",date:"unchecked"}],
]) test("quality literal and operation boundaries through "+redo+" "+example,{skip:!READY},async t=>{
  const f=await qualityFixture(t,{redo,body,pack:false,instruction:"必須語：新規追加。日時：1月2日 8:30",change});
  assert.equal(f.draft.status,"draft");
  await f.run({...f.env,AI:undefined});
  const readers=[f.inbox,f.history,f.thread,f.received];
  for (const read of readers) assert.deepEqual(await read(),{state:"done",items});
  assert.deepEqual(f.sent,[]);
  await protectDoc(f.c,f.previous);
  for (const read of readers) assert.equal(await read(),undefined);
});

for (const redo of [false,"inbox","task"]) for(const [example,body,expected] of [
  ["missing","1月2日 18:30、説明会は10時。会場についてのお知らせです",{date:"attention",length:"attention",required:"ok"}],
  ["complete","1月2日 8:30 会場 10時",{date:"ok",length:"ok",required:"ok"}],
  ["unclear","1月2日 8:30 会場",{date:"unchecked",length:"unchecked",required:"attention"}],
]) test("quality quoted constraints across inbox, history, conversation and MCP "+(redo||"initial")+" "+example,{skip:!READY},async t=>{
  const conditions=example==="unclear" ? "日付：1月2日　時刻：「調整中」。文字数：『短め』" :
    "日付：1月2日　時刻：「8:30」。文字数：『18文字以内』";
  const words="必須語：会場。「10時」も必ず含める";
  const f=await qualityFixture(t,{redo,body,pack:false,
    instruction:redo ? words : conditions+"。"+words,change:conditions});
  assert.equal(f.draft.status,"draft");
  assert.equal((await f.inbox()).state,"pending");
  await f.run({...f.env,AI:undefined});
  const readers=[f.inbox,f.history,f.thread,f.received];
  for (const read of readers) assert.deepEqual(await read(),{state:"done",items:expected});
  assert.deepEqual(f.sent,[]);
  await protectDoc(f.c,f.previous??f.draft.id);
  for (const read of readers) assert.equal(await read(),undefined);
});

for (const redo of [false,"inbox","task"]) for(const [example,dates,body,date] of [
  ["missing","「1月2日 8:30」、「1月3日 9:30」","1月2日 8:30、説明会は10時","attention"],
  ["complete","「1月2日 8:30」、「1月3日 9:30」","1月3日 9:30、1月2日 8:30、説明会は10時","ok"],
  ["unclear","「1月2日 8:30」、「1月3日 未定」","1月2日 8:30、説明会は10時","unchecked"],
  ["range complete","1月2日 『8時』〜『10時』","1月2日 8時〜10時","ok"],
  ["wrong end date","1月2日 『8時』〜『10時』","1月2日 8時、1月3日 10時","attention"],
]) test("quality schedule lists and ranges across all readers "+(redo||"initial")+" "+example,{skip:!READY},async t=>{
  const conditions="日時："+dates+"。必須語：「10時」";
  const f=await qualityFixture(t,{redo,body,pack:false,instruction:redo?"案内を作成":conditions,change:conditions});
  assert.equal(f.draft.status,"draft");
  assert.equal((await f.inbox()).state,"pending");
  await f.run({...f.env,AI:undefined});
  const readers=[f.inbox,f.history,f.thread,f.received];
  for (const read of readers) assert.deepEqual(await read(),{state:"done",items:{date,required:"ok"}});
  assert.deepEqual(f.sent,[]);
  await protectDoc(f.c,f.previous??f.draft.id);
  for (const read of readers) assert.equal(await read(),undefined);
});

for (const redo of [false,"inbox","task"]) for(const [example,time,body,expected] of [
  ["complete","9:30","1月2日 8:30、1月3日 09:30",{date:"ok"}],
  ["partial","9:30","1月2日 8:30、1月3日 19:30",{date:"attention"}],
  ["wrong day","9:30","1月2日 8:30、1月3日 16:00、1月4日 9:30",{date:"attention"}],
  ["unknown","未定","1月2日 8:30、1月3日 9:30",{date:"unchecked"}],
  ["independent word","9:30","1月2日 8:30、1月3日 19:30、説明会は10時",{date:"attention",required:"ok"}],
]) test("quality trailing time instruction across all readers "+(redo||"initial")+" "+example,{skip:!READY},async t=>{
  const note="日時：1月2日「8:30」、1月3日「"+time+"」を必ず含める"+(expected.required?"。「10時」も必ず含める":"");
  await checkTimedRequest(t,redo,note,body,expected);
});

for (const redo of [false,"inbox","task"]) for(const [example,time,join,present,date] of [
  ["invalid clock missing word","9:xx","、",false,"unchecked"],
  ["invalid clock present word","9:xx","、",true,"unchecked"],
  ["undecided clock","未定","は必須　",false,"unchecked"],
  ["invalid clock after predicate","9:xx","は必須　",true,"unchecked"],
  ["valid clock missing word","9:30","は必須　",false,"ok"],
  ["valid clock present word","9:30","は必須　",true,"ok"],
]) test("quality independent word after schedule "+(redo||"initial")+" "+example,{skip:!READY},async t=>{
  const note="日時：1月2日『8:30』、1月3日『"+time+"』"+join+"「10時」も必ず含める";
  const body="1月2日 8:30、1月3日 9:30"+(present?"、説明会は10時":"");
  await checkTimedRequest(t,redo,note,body,{date,required:present?"ok":"attention"});
});

async function checkTimedRequest(t,redo,note,body,expected) {
  const f=await qualityFixture(t,{redo,body,pack:false,instruction:redo?"案内を作成":note,change:note});
  assert.equal(f.draft.status,"draft");
  assert.equal((await f.inbox()).state,"pending");
  await f.run({...f.env,AI:undefined});
  const readers=[f.inbox,f.history,f.thread,f.received];
  for (const read of readers) assert.deepEqual(await read(),{state:"done",items:expected});
  assert.deepEqual(f.sent,[]);
  await protectDoc(f.c,f.previous??f.draft.id);
  for (const read of readers) assert.equal(await read(),undefined);
}

async function appFixture(t) {
  const f=await semanticFixture(t);
  const {c,page,owner,task,project,session}=f;
  await c.query(file("add-draft-quality-production.sql"));
  await c.query("GRANT SELECT ON focus_sessions TO renote_prod_workers_writer");
  for(let i=0;i<2;i++) await c.query(file("add-app-ai-production.sql"));
  assert.ok(Object.values((await c.query(file("verify-app-ai-production.sql"))).rows[0]).every(x=>x===true));
  const { runAppAI }=await import("../src/app-ai.ts");
  const sent=[];
  const env={APP_AI_ENABLED:"true",APP_AI_MODEL:"@cf/test/small",AI:{run:async(_,input)=>{
    sent.push(JSON.stringify(input));
    return {response:'{"picks":[0]}'};
  }}};
  const call=(data,options=env,who=session)=>f.as(()=>runAppAI(c,who,data,options));
  const consent=async(enabled=true,version=null)=>call({action:"configure",enabled,version});
  const summary=(id=page,kind="document",projectId=project)=>({action:"summary",kind,id,projectId});
  const memo=await seedMemo(c,owner.id,{projectId:project,text:"連絡は午後に。"});
  await c.query("UPDATE documents SET excerpt='会場は東京。集合は朝。',source_task_id=$2 WHERE id=$1",[page,task]);
  return {...f,env,sent,call,consent,summary,memo};
}

test("app AI consent is private and required before inference, including after withdrawal", {skip:!READY},async t=>{
  const f=await appFixture(t);
  const {env,call,c,owner,other,summary}=f;
  const state=await call({action:"settings"});
  assert.deepEqual(state,{enabled:false,available:true,version:null});
  assert.equal(await call({...summary(),version:crypto.randomUUID()}),null);
  const {version}=await f.consent();
  assert.equal((await call({action:"settings"},env,{...f.session,subject:other.subject})).enabled,false);
  assert.equal(await call({...summary(),version},env,{...f.session,subject:other.subject}),null);
  assert.equal(await call({...summary(),version},{...env,APP_AI_ENABLED:"false"}),null);
  assert.equal(await call({...summary(),version},{...env,AI:undefined}),null);
  assert.equal(await call({...summary(),version},{...env,APP_AI_MODEL:undefined}),null);
  assert.equal(await f.consent(true,null),null);
  const off=await f.consent(false,version);
  assert.equal(await call({...summary(),version}),null);
  assert.equal(await call({...summary(),version:off.version}),null);
  assert.deepEqual(f.sent,[]);
  assert.deepEqual(await f.as(async()=> (await c.query("SELECT * FROM app_ai_settings")).rows),[]);
  assert.equal(await deleteAccount(c,owner.subject),true);
  assert.equal((await c.query("SELECT FROM app_ai_settings WHERE user_id=$1",[owner.id])).rowCount,0);
});

test("app AI excludes protected, derived, redacted, foreign and out-of-project sources", {skip:!READY},async t=>{
  const f=await appFixture(t);
  const {call,c,owner,project,task,summary,memo,page,foreign,sent}=f;
  const elsewhere=await seedProject(c,owner.id,"別");
  const otherDoc=await seedDocument(c,owner.id,{projectId:elsewhere});
  const {version}=await f.consent();
  const ask=async data=>call({...data,version});
  for(const data of [summary(foreign),summary(otherDoc),summary(page,"document",elsewhere),summary(memo,"memo",null)])
    assert.equal(await ask(data),null);
  await c.query("INSERT INTO context_index_links VALUES($1,'document',$2,'memo',$3) ON CONFLICT DO NOTHING",[owner.id,page,memo]);
  await c.query("UPDATE memos SET protection_enabled=true,memo_text='',memo_text_ciphertext='hidden',protection_label='private',protection_key_version=1,protected_at=now() WHERE id=$1",[memo]);
  assert.equal(await ask(summary(memo,"memo")),null);
  assert.equal(await ask(summary()),null);
  await c.query("UPDATE tasks SET source_memo_text_redacted=true WHERE id=$1",[task]);
  assert.equal(await ask(summary(task,"task")),null);
  assert.deepEqual((await ask({action:"suggest",projectId:project})).items,[]);
  assert.deepEqual(sent,[]);
});

test("app AI returns only eligible excerpts and explained choices, never writes tasks", {skip:!READY},async t=>{
  const f=await appFixture(t);
  const {call,c,owner,task,page,summary,memo,project,sent}=f;
  const {version}=await f.consent();
  const ask=async data=>call({...data,version});
  const fromMemo=await ask(summary(memo,"memo"));
  assert.deepEqual(fromMemo.items,["連絡は午後に。"]);
  assert.deepEqual(await ask({...summary(memo,"memo"),check:fromMemo.stamp}),{valid:true});
  assert.equal(sent.length,1);
  assert.ok((await ask(summary())).items[0].includes("会場"));
  await c.query("UPDATE tasks SET source_memo_text='NEVER_SEND',description='訪問内容',status='in_progress' WHERE id=$1",[task]);
  await seedTask(c,owner.id,{title:"NEVER_SEND"});
  await ask(summary(task,"task"));
  assert.match(sent.at(-1),/会場/);
  await protectDoc(c,page);
  await ask(summary(task,"task"));
  assert.doesNotMatch(sent.at(-1),/会場|スタイル/);
  const next=await ask({action:"suggest",projectId:project});
  assert.equal(next.items[0].id,task);
  assert.match(next.items[0].reason,/進行中/);
  assert.doesNotMatch(JSON.stringify(sent),/NEVER_SEND|hidden|private-fixture/);
  assert.equal((await c.query("SELECT status FROM tasks WHERE id=$1",[task])).rows[0].status,"in_progress");
});

for(const change of ["protect","move","edit","delete","disable","withdraw"]) test("app AI discards in-flight and visible results after "+change,{skip:!READY},async t=>{
  const f=await appFixture(t);
  const {c,call,owner,page,summary,env}=f;
  const {version}=await f.consent();
  const request={...summary(),version};
  const {stamp}=await call(request);
  const mutate=async()=>{
    if(change==="protect") return protectDoc(c,page);
    if(change==="move") return c.query("UPDATE documents SET project_id=NULL WHERE id=$1",[page]);
    if(change==="edit") return c.query("UPDATE documents SET excerpt='new' WHERE id=$1",[page]);
    if(change==="delete") return c.query("DELETE FROM documents WHERE id=$1",[page]);
    if(change==="withdraw") return c.query("INSERT INTO withdrawn_users(supabase_id,email) VALUES($1,'test@example.invalid')",[owner.subject]);
    return f.consent(false,version);
  };
  let mutated=false;
  const result=await call(request,{...env,AI:{run:async()=>{
    await c.query("RESET ROLE");
    try {await mutate();mutated=true;} finally {await c.query("SET ROLE renote_prod_workers_writer")}
    return {response:'{"picks":[0]}'};
  }}}).catch(()=>null);
  assert.equal(mutated,true);
  assert.equal(result,null);
  assert.equal(await call({...request,check:stamp}).catch(()=>null),null);
});

test("app AI parses only unresolved fields and rejects arbitrary model output", {skip:!READY},async t=>{
  const f=await appFixture(t);
  const {call,env,sent}=f;
  const {version}=await f.consent();
  const parse=(line,options=env)=>call({action:"parse",line,version},options);
  assert.deepEqual(await parse("金曜までに LP 直す #P !高"),{});
  assert.equal(sent.length,0);
  const answer=response=>({...env,AI:{run:async()=>({response})}});
  assert.deepEqual(await parse("明日 急ぎで対応",answer('{"priority":"高"}')),{priority:"高"});
  for(const json of ['{"priority":"高","id":"1"}','{"priority":"極"}','{"date":"2000-02-31"}',"not-json"])
    assert.deepEqual(await parse("明日 急ぎで対応",answer(json)),{});
  assert.deepEqual(await parse("明日 急ぎで対応",{...env,AI:{run:async()=>{throw Error("not logged")}}}),{});
});

test("app AI prioritizes due tasks and scopes recent activity and artifacts to one project", {skip:!READY},async t=>{
  const f=await appFixture(t);
  const {c,project,owner,other,task,call,sent}=f;
  const {version}=await f.consent();
  const another=await seedProject(c,owner.id,"Private");
  await seedTask(c,owner.id,{projectId:another,title:"OTHER_PROJECT"});
  const due=await seedTask(c,owner.id,{projectId:project,title:"今日の作業"});
  await c.query("UPDATE tasks SET scheduled_at=(now() AT TIME ZONE 'UTC') WHERE id=$1",[due]);
  await c.query("UPDATE tasks SET updated_at=now()-interval '10 days' WHERE id=$1",[task]);
  const foreign=await seedProject(c,other.id,"OTHER_OWNER");
  const options={action:"suggest",projectId:project,version};
  assert.equal(await call({...options,projectId:foreign}),null);
  assert.equal(sent.length,0);
  const result=await call(options);
  assert.equal(result.items[0].id,due);
  assert.match(result.items[0].reason,/今日/);
  assert.match(sent[0],/7日/);
  assert.match(sent[0],/関連資料/);
  assert.doesNotMatch(sent[0],/OTHER_PROJECT|OTHER_OWNER|会場|スタイル/);
  await c.query("UPDATE tasks SET project_id=$2 WHERE id=$1",[due,another]);
  assert.equal(await call({...options,check:result.stamp}),null);
  assert.equal(sent.length,1);
  await assert.rejects(call(options,{...f.env,AI:{run:async()=>({response:'{"picks":[999]}'})}}),/unavailable/);
});

test("app AI rejects re-enabled stale consent and checks linked material before displaying", {skip:!READY},async t=>{
  const f=await appFixture(t);
  const {page,memo,project,owner,c,call,consent,summary}=f;
  const {version}=await consent();
  const req={...summary(),version};
  const first=await call(req);
  const off=await consent(false,version);
  const on=await consent(true,off.version);
  assert.equal(await call({...req,check:first.stamp}),null);
  assert.equal(await call(req),null);
  const another=await seedProject(c,owner.id,"Other");
  await c.query("INSERT INTO context_index_links VALUES($1,'document',$2,'memo',$3) ON CONFLICT DO NOTHING",[owner.id,page,memo]);
  await c.query("UPDATE memos SET project_id=$2 WHERE id=$1",[memo,another]);
  assert.equal(await call({...summary(page,"document",project),version:on.version}),null);
  assert.equal(f.sent.length,1);
});

const usageOn = { AI_USAGE_ENABLED:"true" };
const cap = values => ({...usageOn,AI_USAGE_DAILY_LIMITS:JSON.stringify(values)});
async function installUsage(f) {
  for(let i=0;i<2;i++) await f.c.query(file("add-ai-usage-production.sql"));
  assert.ok(Object.values((await f.c.query(file("verify-ai-usage-production.sql"))).rows[0]).every(Boolean));
  const {runAppAI}=await import("../src/app-ai.ts");
  return (who=f.session,env=usageOn)=>f.as(()=>runAppAI(f.c,who,{action:"usage"},env));
}
const byKind = (result,kind) => result.items.find(i=>i.kind===kind);

test("daily usage keeps app calls separate, drops denied sources and checks, and falls back at caps",{skip:!READY},async t=>{
  const f=await appFixture(t), usage=await installUsage(f);
  const {call,summary,sent,env,foreign,c,page,project}=f;
  const opts={...env,...cap({parse:1,suggest:1,summary:1})};
  opts.AI={run:async(_,data)=>{
    sent.push(1);
    return {response:JSON.stringify(data.messages[1].content.includes("unresolved")?{priority:"高"}:{picks:[0]})};
  }};
  const {version}=await f.consent();
  const ask=data=>call({...data,version},opts);
  await ask({action:"parse",line:"明日 入力 !高"});
  assert.equal(await ask(summary(foreign)),null);
  assert.equal((await ask({action:"parse",line:"急ぎの確認"})).priority,"高");
  const today=(await usage()).day;
  assert.deepEqual(await ask({action:"parse",line:"急ぎの確認"}),{usage_limited:true,usage_day:today});
  for(const data of [summary(),{action:"suggest",projectId:project}]){
    const first=await ask(data);
    assert.ok(first.items.length);
    assert.deepEqual(await ask({...data,check:first.stamp}),{valid:true});
    const fallback=await ask(data);
    assert.equal(fallback.usage_limited,true);
    assert.equal(fallback.usage_day,today);
    assert.ok(fallback.items.length);
    assert.deepEqual(await ask({...data,check:fallback.stamp}),{valid:true});
  }
  assert.equal(sent.length,3);
  await protectDoc(c,page);
  assert.equal(await ask(summary()),null);
  const report=await usage(f.session,opts);
  for(const kind of ["summary","suggest","parse"]){
    const stats=byKind(report,kind);
    assert.equal(stats.limit,1);
    assert.equal(stats.today.count,1);
    assert.ok(stats.today.input_bytes>0 && stats.today.output_bytes>0 && stats.today.elapsed_ms>=0);
  }
  assert.doesNotMatch(JSON.stringify(report),/急ぎ|東京|user_id|subject|title|instruction/);
});

test("daily usage enforces owner RLS, midnight, 30-day totals and account erasure",{skip:!READY},async t=>{
  const f=await appFixture(t),usage=await installUsage(f);
  const {c,owner,other,session}=f;
  const {day}=await usage();
  await c.query(`INSERT INTO ai_usage_daily(user_id,day,kind,calls,input_bytes,output_bytes,elapsed_ms)
    SELECT $1,$2::date-offset_days,'summary',2,8,4,5 FROM unnest(ARRAY[-1,0,29,30]) offset_days`,[owner.id,day]);
  const report=await usage();
  assert.equal(report.items.length,7);
  const entry=byKind(report,"summary");
  assert.equal(entry.today.count,2);
  assert.deepEqual(entry.last30,{count:4,input_bytes:16,output_bytes:8,elapsed_ms:10});
  assert.ok((await usage({...session,subject:other.subject})).items.every(x=>x.last30.count===0));
  await f.as(async()=>{
    assert.equal((await c.query("SELECT * FROM ai_usage_daily")).rowCount,0);
    const {browser}=await import("../src/bot-requests.ts");
    await browser(c,{...session,subject:other.subject},false,async()=>{
      assert.equal((await c.query("SELECT * FROM ai_usage_daily")).rowCount,0);
      assert.equal((await c.query("UPDATE ai_usage_daily SET calls=0")).rowCount,0);
    });
  });
  assert.equal(await deleteAccount(c,owner.subject),true);
  assert.equal((await c.query("SELECT * FROM ai_usage_daily WHERE user_id=$1",[owner.id])).rowCount,0);
  await assert.rejects(usage());
});

test("daily usage serializes the final slot across connections without blocking other owners",{skip:!READY},async t=>{
  const f=await appFixture(t),usage=await installUsage(f);
  const {runAppAI}=await import("../src/app-ai.ts");
  const {version}=await f.consent();
  const {client:peer}=await makeAuthzDb();
  try{
    await peer.query("SET ROLE renote_prod_workers_writer");
    const env={...f.env,...cap({summary:1})};
    const data={...f.summary(),version};
    const results=await Promise.all([f.call(data,env),runAppAI(peer,f.session,data,env)]);
    assert.equal(f.sent.length,1);
    assert.equal(results.filter(r=>r.usage_limited).length,1);
    assert.equal(byKind(await usage(),"summary").today.count,1);
    assert.equal(byKind(await usage({...f.session,subject:f.other.subject}),"summary").today.count,0);
  }finally{await peer.query("RESET ROLE");peer.release()}
});

test("daily usage counts MCP packs and query embeddings separately and keeps authorized text search",{skip:!READY},async t=>{
  const f=await semanticFixture(t);
  await f.c.query(file("add-draft-quality-production.sql"));
  const usage=await installUsage(f);
  const env={...f.env,...cap({context:2,embedding:1})};
  await f.read(undefined,env);
  const limited=await f.read(undefined,env);
  assert.equal(limited.usage_limited,true);
  assert.ok(limited.items.some(i=>i.id===f.task));
  const browser=await f.as(()=>queryBrowserContextPack(f.c,f.session,contextPackSchema.parse({scope:{task_id:f.task}}),true,env));
  assert.equal(browser.usage_limited,true);
  assert.equal(f.inputs.length,1);
  await assert.rejects(f.read(undefined,env,{...f.token,scopes:[]}));
  const totals=await usage();
  assert.equal(byKind(totals,"embedding").today.count,1);
  assert.equal(byKind(totals,"context").today.count,3);
});

test("daily usage defers capped indexing without losing work or preventing protection cleanup",{skip:!READY},async t=>{
  const f=await semanticFixture(t);
  const {c,env,page,drain,vectors,inputs}=f;
  await c.query(file("add-draft-quality-production.sql"));
  const usage=await installUsage(f);
  await drain();
  assert.ok(vectors.size);
  Object.assign(env,cap({embedding:0}));
  const before=inputs.length;
  await protectDoc(c,page);
  await c.query("UPDATE tasks SET title='再開' WHERE id=$1",[f.task]);
  await drain();
  assert.equal(inputs.length,before);
  const pending=await c.query("SELECT * FROM context_index_jobs WHERE action='index' AND state='pending' AND kind='task' AND source_id=$1",[f.task]);
  assert.equal(pending.rowCount,1);
  assert.equal(pending.rows[0].attempts,0);
  assert.equal(pending.rows[0].lease,null);
  assert.equal((await c.query("SELECT FROM context_index_jobs WHERE kind='document' AND source_id=$1 AND action='index'",[page])).rowCount,0);
  assert.equal(byKind(await usage(),"embedding").today.count,0);
  Object.assign(env,cap({embedding:1}));
  await c.query("UPDATE context_index_jobs SET next_at=now() WHERE revision=$1",[pending.rows[0].revision]);
  await f.dispatch();
  const ticket=f.tickets.shift();
  await f.processTicket(ticket);
  await f.processTicket(ticket);
  assert.equal(byKind(await usage(),"embedding").today.count,1);
  assert.equal((await c.query("SELECT state FROM context_index_jobs WHERE revision=$1",[ticket.revision])).rows[0].state,"ready");
});

test("daily usage checks a draft with rules only and exposes limit through authorized inbox and MCP",{skip:!READY},async t=>{
  const f=await qualityFixture(t),usage=await installUsage(f);
  const env={...f.env,...cap({quality:0})};
  await f.run(env);
  assert.equal(f.sent.length,0);
  for(const read of [f.inbox,f.history,f.thread,f.received]){
    const result=await read();
    assert.equal(result.usage_limited,true);
    assert.equal(result.usage_day,(await usage()).day);
    assert.equal(result.items.required,"ok");
  }
  await f.run(env);
  assert.equal(byKind(await usage(),"quality").today.count,1);
  await f.c.query("UPDATE bot_draft_checks SET usage_limited_on=usage_limited_on-1");
  for(const read of [f.inbox,f.history,f.thread,f.received]){
    const result=await read();
    assert.equal(result.usage_limited,undefined);
    assert.equal(result.usage_day,undefined);
    assert.equal(result.items.required,"ok");
  }
});

test("daily usage counts each saved request once even on replay and preserves saves on metering failure",{skip:!READY},async t=>{
  const f=await semanticFixture(t);
  await f.c.query(file("add-draft-quality-production.sql"));
  const usage=await installUsage(f);
  const flags=cap({request:0});
  const args={client_operation_id:crypto.randomUUID(),request_mode:"overnight"};
  const saved=await f.create(f.task,args,flags);
  assert.equal(saved.usage_limited,true);
  assert.equal((await f.create(f.task,args,flags)).replayed,true);
  assert.equal(byKind(await usage(),"request").today.count,1);
  await f.c.query("ALTER TABLE ai_usage_daily RENAME TO unavailable_usage");
  assert.equal((await f.create(f.task,{request_mode:"overnight"},flags)).replayed,false);
  assert.ok((await f.read(undefined,{...f.env,...usageOn})).items.length);
});

test("daily usage failed embedding dispatch spends one slot but redeliveries and deferred retries spend none",{skip:!READY},async t=>{
  const f=await semanticFixture(t);
  await f.c.query(file("add-draft-quality-production.sql"));
  const usage=await installUsage(f);
  await f.drain();
  await f.c.query("UPDATE tasks SET title='再試行' WHERE id=$1",[f.task]);
  Object.assign(f.env,cap({embedding:1}));
  let attempts=0;
  f.env.AI.run=async()=>{attempts++;throw Error("unavailable")};
  await f.drain();
  assert.equal(attempts,1);
  await f.c.query("UPDATE context_index_jobs SET next_at=now() WHERE action='index' AND kind='task' AND source_id=$1",[f.task]);
  await f.drain();
  assert.equal(attempts,1);
  assert.equal(byKind(await usage(),"embedding").today.count,1);
  const job=await f.c.query("SELECT attempts,state,lease,next_at>now() AS deferred FROM context_index_jobs WHERE action='index' AND kind='task' AND source_id=$1",[f.task]);
  assert.deepEqual(job.rows,[{attempts:1,state:"pending",lease:null,deferred:true}]);
});

test("daily usage rule retry stops provider dispatch at limit and hides checks after protection",{skip:!READY},async t=>{
  const f=await qualityFixture(t),usage=await installUsage(f);
  const env={...f.env,...cap({quality:1})};
  let attempts=0;
  env.AI.run=async()=>{attempts++;throw Error("unavailable")};
  for(let i=0;i<3;i++){
    await f.c.query("UPDATE bot_draft_checks SET next_at=now()");
    await f.run(env);
  }
  assert.equal(attempts,1);
  assert.equal((await f.inbox()).usage_limited,true);
  assert.equal(byKind(await usage(),"quality").today.count,2);
  await protectDoc(f.c,f.page);
  assert.equal(await f.inbox(),undefined);
  assert.equal(await f.received(),undefined);
});

test("daily usage unavailable on protected material before checking",{skip:!READY},async t=>{
  const f=await qualityFixture(t),usage=await installUsage(f);
  await protectDoc(f.c,f.page);
  await f.run({...f.env,...usageOn});
  assert.deepEqual(f.sent,[]);
  assert.equal(byKind(await usage(),"quality").today.count,0);
  assert.equal(await f.history(),undefined);
});

test("daily usage notifies the sending MCP client on the last request and replay, preserving delivery and text search",{skip:!READY},async t=>{
  const f=await semanticFixture(t);
  await f.c.query(file("add-draft-quality-production.sql"));
  const usage=await installUsage(f);
  const env={...f.env,...cap({request:1})};
  const {bindAssigneeRoute,createMcpBotRequest}=await import("../src/bot-requests.ts");
  const scopes=["tasks:read","bot_requests:create","bot_requests:read","documents:draft:create","documents:read"];
  const sender=await f.connection(f.owner,scopes);
  await f.as(()=>bindAssigneeRoute(f.c,f.session,{slot:"muse",connection_id:f.token.connectionId},{muse:true}));
  const version=(await f.c.query(`SELECT xmin::text||':'||to_char(updated_at,'YYYY-MM-DD"T"HH24:MI:SS.US')||'Z' AS version FROM tasks WHERE id=$1`,[f.task])).rows[0].version;
  const input={client_operation_id:crypto.randomUUID(),source_kind:"task",source_id:f.task,assignee_slot:"muse",
    expected_source_version:version,operation:"create_document_draft",instruction:"出張の計画"};
  const send=()=>f.as(()=>useBotConnection(f.c,sender,scopes,(actor,c)=>createMcpBotRequest(c,actor,input,env),{exclusive:true}));
  const first=await send();
  assert.equal(first.usage_limited,true);
  assert.equal((await send()).usage_limited,true);
  assert.equal((await f.received()).items[0].id,first.id);
  const pack=await f.read({bot_request_id:first.id},env);
  assert.equal(pack.usage_limited,true);
  assert.equal(pack.usage_day,(await usage()).day);
  assert.ok(pack.items.some(i=>i.id===f.task));
  assert.deepEqual(f.inputs,[]);
  assert.equal(byKind(await usage(),"request").today.count,1);
  await f.read(undefined,env);
  assert.equal(f.inputs.length,1);
});

test("daily usage counts an inbox redo once and warns again when the saved review is replayed",{skip:!READY},async t=>{
  const f=await qualityFixture(t),usage=await installUsage(f);
  const id=(await f.c.query("SELECT request_id FROM bot_draft_checks WHERE state='pending'")).rows[0].request_id;
  const body={decision:"redo",note:"見出しを追加",client_operation_id:crypto.randomUUID()};
  const send=()=>f.as(()=>reviewBrowserBotRequest(f.c,f.session,id,body,
    {overnight:false,canNotify:()=>false,usage:cap({request:0})}));
  const first=await send();
  assert.equal(first.reply.usage_limited,true);
  assert.equal(first.reply.usage_day,(await usage()).day);
  const replay=await send();
  assert.equal(replay.replayed,true);
  assert.equal(replay.reply.usage_limited,true);
  assert.equal(replay.reply.usage_day,first.reply.usage_day);
  assert.equal(byKind(await usage(),"request").today.count,1);
});

test("daily usage background completion is owner-bound and cannot resurrect erased rows",{skip:!READY},async t=>{
  const f=await appFixture(t),usage=await installUsage(f);
  const {collectUsage}=await import("../src/ai-usage.ts");
  const {version}=await f.consent();
  const pending=[];
  async function queue(){
    const scope=collectUsage({...f.env,...usageOn,HYPERDRIVE_WRITER:{connectionString:"mock"}},
      {waitUntil:p=>pending.push(p)},async(_,run)=>f.as(()=>run(f.c)));
    await f.call({...f.summary(),version},scope.env);
    return async()=>{scope.flush();await Promise.all(pending)};
  }
  const flush=await queue();
  assert.equal(byKind(await usage(),"summary").today.output_bytes,0);
  await flush();
  assert.ok(byKind(await usage(),"summary").today.output_bytes>0);
  const late=await queue();
  await deleteAccount(f.c,f.owner.subject);
  await late();
  assert.equal((await f.c.query("SELECT FROM ai_usage_daily WHERE user_id=$1",[f.owner.id])).rowCount,0);
});

test("daily usage keeps a reached limit on counter write failure without failing the summary",{skip:!READY},async t=>{
  const f=await appFixture(t),usage=await installUsage(f);
  const env={...f.env,...cap({summary:1})};
  const {version}=await f.consent();
  const request={...f.summary(),version};
  await f.call(request,env);
  await f.c.query("REVOKE UPDATE(calls) ON ai_usage_daily FROM renote_prod_workers_writer,renote_workers_writer");
  const fallback=await f.call(request,env);
  assert.equal(fallback.usage_limited,true);
  assert.ok(fallback.items.length);
  assert.equal(f.sent.length,1);
  assert.equal(byKind(await usage(),"summary").today.count,1);
});

test("daily usage applies the same owner override for dispatch and the settings report",{skip:!READY},async t=>{
  const f=await appFixture(t),usage=await installUsage(f);
  const env={...f.env,...cap({summary:5,by_user:{[f.owner.id]:{summary:0}}})};
  const {version}=await f.consent();
  assert.equal((await f.call({...f.summary(),version},env)).usage_limited,true);
  assert.deepEqual(f.sent,[]);
  assert.equal(byKind(await usage(f.session,env),"summary").limit,0);
  const peer=await usage({...f.session,subject:f.other.subject},env);
  assert.equal(byKind(peer,"summary").limit,5);
  assert.doesNotMatch(JSON.stringify(peer),/by_user/);
});

// Start from a committed daily row. The second connection holds the row and
// commits the source change only after the owner's UPSERT is in flight.
async function duringReservation(f,kind,change,run,wait=0) {
  const {client:peer}=await makeAuthzDb();
  const key=[f.owner.id,kind];
  const original=f.c.query;
  let release;
  try {
    await peer.query(`INSERT INTO ai_usage_daily(user_id,kind,day)
      VALUES($1,$2,(now() AT TIME ZONE 'Asia/Tokyo')::date) ON CONFLICT DO NOTHING`,key);
    await peer.query("BEGIN");
    await peer.query("SELECT FROM ai_usage_daily WHERE user_id=$1 AND kind=$2 FOR UPDATE",key);
    await change(peer);
    f.c.query=function(sql,...args) {
      const result=original.call(this,sql,...args);
      if(!release && typeof sql==="string" && sql.includes("INSERT INTO ai_usage_daily") && args[0][2]===kind){
        release=(async()=>{
          if(wait) await new Promise(resolve=>setTimeout(resolve,wait));
          await peer.query("COMMIT");
        })();
      }
      return result;
    };
    const result=await run();
    assert.ok(release,"reservation attempted");
    return result;
  } finally {
    f.c.query=original;
    if(release) await release;
    else await peer.query("ROLLBACK");
    peer.release();
  }
}

const emptyTotals={count:0,input_bytes:0,output_bytes:0,elapsed_ms:0};

test("daily usage race discards pre-dispatch summary, suggestion and consent changes without spending slots",{skip:!READY},async t=>{
  const f=await appFixture(t), usage=await installUsage(f);
  const env={...f.env,...cap({summary:1,suggest:1,parse:1})};
  const {version}=await f.consent();
  const call=data=>f.call({...data,version},env);
  const suggest={action:"suggest",projectId:f.project};
  assert.equal(await duringReservation(f,"summary",c=>protectDoc(c,f.page),()=>call(f.summary())),null);
  assert.equal(await duringReservation(f,"suggest",c=>c.query("UPDATE tasks SET title='更新' WHERE id=$1",[f.task]),()=>call(suggest)),null);
  const report=await usage();
  assert.deepEqual(f.sent,[]);
  for(const kind of ["summary","suggest"]) assert.deepEqual(byKind(report,kind).today,emptyTotals);
  for(const item of [f.summary(f.memo,"memo"),suggest]){
    const next=await call(item);
    assert.ok(next.items.length);
    assert.equal(next.usage_limited,undefined);
  }
  assert.equal(f.sent.length,2);
  const parse={action:"parse",line:"急ぎの確認"};
  assert.equal(await duringReservation(f,"parse",c=>c.query("UPDATE app_ai_settings SET enabled=false,version=gen_random_uuid() WHERE user_id=$1",[f.owner.id]),()=>call(parse)),null);
  assert.equal(f.sent.length,2);
  assert.deepEqual(byKind(await usage(),"parse").today,emptyTotals);
});

test("daily usage race rolls back protected check input and keeps a slot for another draft",{skip:!READY},async t=>{
  const f=await qualityFixture(t), usage=await installUsage(f);
  const env={...f.env,...cap({quality:1})};
  await duringReservation(f,"quality",c=>protectDoc(c,f.page),()=>f.run(env));
  assert.deepEqual(f.sent,[]);
  assert.equal(await f.inbox(),undefined);
  assert.deepEqual(byKind(await usage(),"quality").today,emptyTotals);
  const task=await seedTask(f.c,f.owner.id,{projectId:f.project,title:"次の旅費"});
  await f.c.query("UPDATE tasks SET objective='旅費の確認' WHERE id=$1",[task]);
  const next=await f.create(task,{instruction:"旅費の確認"});
  const item=(await f.as(()=>useBotConnection(f.c,f.token,["bot_requests:read"],
    (actor,c)=>queryBotRequests(c,actor,{view:"pending",limit:10},null,{draftChecks:true,conversations:true})))).items[0];
  await f.read({bot_request_id:next.id},f.env);
  const {runBotWrite}=await import("../src/bot-writes.ts");
  await f.as(()=>useBotConnection(f.c,f.token,["documents:draft:create"],(actor,c)=>runBotWrite(c,actor,"create_document_draft",
    {request_id:item.write_request_id,bot_request_id:item.id,project_id:f.project,title:"次の下書き",body:"旅費を確認"},
    crypto.randomUUID(),new AbortController().signal,undefined,{botRequestsEnabled:true,draftChecks:true})));
  await f.run(env);
  assert.equal(f.sent.length,1);
  assert.equal(byKind(await usage(),"quality").today.count,1);
});

test("daily usage race keeps dispatched browser embeddings even if the pack version changed",{skip:!READY},async t=>{
  const f=await semanticFixture(t);
  await f.c.query(file("add-draft-quality-production.sql"));
  const usage=await installUsage(f);
  const {client:peer}=await makeAuthzDb();
  const env={...f.env,...cap({embedding:1}),AI:{run:async(...args)=>{
    await peer.query("UPDATE tasks SET title='新しい旅費' WHERE id=$1",[f.task]);
    return f.env.AI.run(...args);
  }}};
  const read=()=>f.as(()=>queryBrowserContextPack(f.c,f.session,contextPackSchema.parse({scope:{task_id:f.task},query:"旅費"}),true,env));
  try {
    await assert.rejects(duringReservation(f,"embedding",c=>c.query("UPDATE tasks SET title='変更' WHERE id=$1",[f.task]),read),{code:"target_unavailable"});
    assert.deepEqual(f.inputs,[]);
    assert.deepEqual(byKind(await usage(),"embedding").today,emptyTotals);
    await assert.rejects(read(),{code:"target_unavailable"});
    assert.equal(byKind(await usage(),"embedding").today.count,1);
    const pack=await read();
    assert.equal(pack.usage_limited,true);
    assert.ok(pack.items.some(i=>i.id===f.task));
    assert.equal(f.inputs.length,1);
  }finally{peer.release()}
});

test("daily usage race transient contention neither persists nor reports a daily limit",{skip:!READY},async t=>{
  const f=await qualityFixture(t),usage=await installUsage(f);
  const env={...f.env,...usageOn};
  const used=c=>c.query("UPDATE ai_usage_daily SET calls=1 WHERE user_id=$1 AND kind='quality'",[f.owner.id]);
  await duringReservation(f,"quality",used,()=>f.run(env),110);
  assert.equal(f.sent.length,0);
  for(const read of [f.inbox,f.history,f.thread,f.received]){
    const check=await read();
    assert.equal(check.items.required,"ok");
    assert.equal(check.usage_limited,undefined);
  }
  assert.equal(byKind(await usage(),"quality").today.count,2);
  const pack=await duringReservation(f,"context",async()=>{},()=>f.read(undefined,env),110);
  assert.equal(pack.usage_limited,undefined);
  assert.equal(pack.usage_deferred,true);
  assert.ok(pack.items.length);
  assert.equal(byKind(await usage(),"context").today.count,1);

  // The HTTP path flushes after responding. A known exhausted cap remains
  // distinguishable even if its counter cannot be incremented immediately.
  const {collectUsage}=await import("../src/ai-usage.ts");
  const pending=[];
  const scope=collectUsage({...env,...cap({context:1}),HYPERDRIVE_WRITER:{connectionString:"mock"}},
    {waitUntil:p=>pending.push(p)},async(_,run)=>f.as(()=>run(f.c)));
  const limited=await duringReservation(f,"context",async()=>{},()=>f.read(undefined,scope.env),110);
  assert.equal(limited.usage_limited,true);
  assert.equal(limited.usage_deferred,undefined);
  scope.flush();
  scope.flush();
  await Promise.all(pending);
  assert.equal(byKind(await usage(),"context").today.count,2);
});

test("daily usage race counts two concurrent successful packs exactly once each",{skip:!READY},async t=>{
  const f=await semanticFixture(t);
  await f.c.query(file("add-draft-quality-production.sql"));
  const usage=await installUsage(f);
  const {client:peer}=await makeAuthzDb();
  let entered,release;
  const ready=new Promise(resolve=>entered=resolve),hold=new Promise(resolve=>release=resolve);
  let calls=0;
  const env={...f.env,...usageOn,AI:{run:async(...args)=>{
    if(++calls===1){entered();await hold}
    return f.env.AI.run(...args);
  }}};
  const read=c=>queryBrowserContextPack(c,f.session,contextPackSchema.parse({scope:{task_id:f.task},query:"旅費"}),true,env);
  try {
    await peer.query("SET ROLE renote_prod_workers_writer");
    const first=f.as(()=>read(f.c));
    await Promise.race([ready,first.then(()=>assert.fail("missing dispatch"))]);
    const second=read(peer);
    const timer=setTimeout(release,130);
    const both=await Promise.all([first,second]);
    clearTimeout(timer);
    for(const pack of both){
      assert.ok(pack.items.length);
      assert.equal(pack.usage_limited,undefined);
    }
    const report=await usage();
    assert.equal(byKind(report,"context").today.count,2);
    assert.equal(byKind(report,"embedding").today.count,calls);
  } finally {release();await peer.query("RESET ROLE");peer.release()}
});

test("daily usage MCP keeps only dispatched embeddings across receipt and response failures",{skip:!READY},async t=>{
  const f=await semanticFixture(t);
  await f.c.query(file("add-draft-quality-production.sql"));
  const usage=await installUsage(f);
  const readWithLimit=n=>({...f.env,...cap({embedding:n})});
  const env=readWithLimit(1);
  const request=await f.create(f.task,{instruction:"旅費を確認"});
  const input={bot_request_id:request.id};
  const total=async()=>byKind(await usage(),"embedding").today;

  await assert.rejects(duringReservation(f,"embedding",peer=>peer.query(
    "UPDATE tasks SET title='旅費を確認' WHERE id=$1",[f.task]),()=>f.read(input,env)),{code:"target_unavailable"});
  assert.equal(f.inputs.length,0);
  assert.deepEqual(await total(),emptyTotals);

  // Fail the delivery statement inside the real transaction, after inference.
  const query=f.c.query;
  let attempted=false;
  f.c.query=function(sql,...args) {
    if (sql.includes("INSERT INTO context_request_sources")) {
      attempted=true;
      return query.call(this,"SELECT 1/0");
    }
    return query.call(this,sql,...args);
  };
  try {
    await assert.rejects(f.read(input,env),{code:"22012"});
  } finally { f.c.query=query; }
  assert.ok(attempted);
  assert.equal(f.inputs.length,1);
  assert.equal((await total()).count,1);
  const fallback=await f.read(input,env);
  assert.equal(fallback.usage_limited,true);
  assert.ok(fallback.items.some(item=>item.id===f.task));
  assert.equal(f.inputs.length,1);

  // Loss of the MCP response after selection must not refund the next slot.
  const next=readWithLimit(2);
  await assert.rejects(f.as(()=>useBotConnection(f.c,f.token,f.token.scopes,async(actor,db)=>{
    await queryBotContextPack(db,actor,contextPackSchema.parse(input),true,next);
    throw new Error("response dropped");
  })),/response dropped/);
  assert.equal((await total()).count,2);
  assert.equal((await f.read(input,next)).usage_limited,true);
  assert.equal(f.inputs.length,2);
  assert.equal((await total()).count,2);

  // The owner can disconnect during inference. Do not return the sources
  // even though the provider was called and the slot is retained.
  const {client:peer}=await makeAuthzDb();
  try {
    const changed={...readWithLimit(3),AI:{run:async(...args)=>{
      const result=await f.env.AI.run(...args);
      await peer.query("UPDATE bot_connections SET revoked_at=clock_timestamp() WHERE id=$1",[f.token.connectionId]);
      return result;
    }}};
    await assert.rejects(f.read(input,changed),/Unauthorized/);
    assert.equal(f.inputs.length,3);
    assert.equal((await total()).count,3);
    await assert.rejects(f.read(input,changed),/Unauthorized/);
    assert.equal((await total()).count,3);
  } finally {peer.release()}
});

test("daily usage MCP cancellation while committing restores only the unsent reservations",{skip:!READY},async t=>{
  const f=await semanticFixture(t);
  await f.c.query(file("add-draft-quality-production.sql"));
  const usage=await installUsage(f),env={...f.env,...cap({embedding:2})};
  await f.read(undefined,env);
  const before=await usage();
  const controller=new AbortController();
  const query=f.c.query;
  let committed=false;
  f.c.query=async function(sql,...args) {
    const result=await query.call(this,sql,...args);
    if(sql==="COMMIT" && !committed) {
      committed=true;
      controller.abort();
    }
    return result;
  };
  try {
    await assert.rejects(f.as(()=>useBotConnection(f.c,f.token,f.token.scopes,(actor,db)=>
      queryBotContextPack(db,actor,contextPackSchema.parse({scope:{task_id:f.task},query:"旅費"}),true,env,controller.signal))));
  } finally { f.c.query=query; }
  assert.ok(committed);
  assert.equal(f.inputs.length,1);
  const after=await usage();
  for(const kind of ["context","embedding"]) assert.deepEqual(byKind(after,kind).today,byKind(before,kind).today);
  assert.equal((await f.read(undefined,env)).usage_limited,undefined);
  assert.equal((await f.read(undefined,env)).usage_limited,true);
  assert.equal(f.inputs.length,2);
});

test("daily usage pending request defers inference until its count commits without blocking delivery or counting replays",{skip:!READY},async t=>{
  const {collectUsage}=await import("../src/ai-usage.ts");
  let state;
  const f=await qualityFixture(t,{createRequest:async (fixture,instruction)=>{
    const usage=await installUsage(fixture);
    const env={...fixture.env,...cap({request:1}),BOT_DRAFT_CHECKS_ENABLED:"true"};
    const pending=[];
    const scope=collectUsage({...env,HYPERDRIVE_WRITER:{connectionString:"mock"}},
      {waitUntil:p=>pending.push(p)},async(_,run)=>fixture.as(()=>run(fixture.c)));
    const args={client_operation_id:crypto.randomUUID(),instruction};
    const create=()=>fixture.create(fixture.task,args,scope.env);
    const saved=await duringReservation(fixture,"request",async()=>{},create,125);
    assert.equal(saved.replayed,false);
    assert.equal(saved.usage_limited,undefined);
    const read=()=>fixture.read({bot_request_id:saved.id},env);
    const pack=await read();
    state={usage,scope,pending,create,saved,pack,replay:await create()};
    return saved;
  }});
  const {usage,scope,create,pending,saved,pack,replay}=state;
  await f.run({...f.env,...cap({request:1})});
  assert.ok(pack.items.some(item=>item.id===f.task));
  assert.deepEqual([f.inputs.length,f.sent.length],[0,0]);
  assert.equal((await f.inbox()).items.required,"ok");
  assert.equal((await f.inbox()).usage_limited,undefined);
  assert.ok(replay.replayed);
  for(const row of [saved,replay,pack]){
    assert.equal(row.usage_deferred,true);
    assert.equal(row.usage_limited,undefined);
  }
  scope.flush();scope.flush();
  await Promise.all(pending);
  const again=await create();
  assert.ok(again.replayed);
  assert.equal(again.usage_limited,true);
  assert.equal(again.usage_deferred,undefined);
  assert.equal(again.usage_day,(await usage()).day);
  assert.equal(byKind(await usage(),"request").today.count,1);
  assert.equal(f.inputs.length,0);
});

test("daily usage pending request switches from temporary to actual limit and permits unrelated tasks",{skip:!READY},async t=>{
  const f=await semanticFixture(t);
  await f.c.query(file("add-draft-quality-production.sql"));
  const usage=await installUsage(f);
  const {collectUsage}=await import("../src/ai-usage.ts");
  const env={...f.env,...cap({request:1})};
  const pending=[];
  const scope=collectUsage({...env,HYPERDRIVE_WRITER:{connectionString:"mock"}},
    {waitUntil:p=>pending.push(p)},async(_,run)=>f.as(()=>run(f.c)));
  const request=await duringReservation(f,"request",async()=>{},()=>f.create(f.task,{instruction:"旅費"},scope.env),125);
  const read=()=>f.read({bot_request_id:request.id},env);
  const temporary=await read();
  assert.equal(f.inputs.length,0);
  assert.equal(temporary.usage_deferred,true);
  assert.equal(temporary.usage_limited,undefined);
  await f.read(undefined,env);
  assert.equal(f.inputs.length,1);
  scope.flush();await Promise.all(pending);
  const limited=await read();
  assert.equal(limited.usage_limited,true);
  assert.equal(limited.usage_deferred,undefined);
  assert.equal(f.inputs.length,1);
  const under=await f.read({bot_request_id:request.id},{...env,...cap({request:2})});
  assert.equal(under.usage_deferred,undefined);
  assert.equal(under.usage_limited,undefined);
  assert.equal(f.inputs.length,2);
  assert.equal(byKind(await usage(),"request").today.count,1);
});

test("daily usage pending request survives a lost flush, remains owner-only and drains once on a later report",{skip:!READY},async t=>{
  const f=await semanticFixture(t);
  await f.c.query(file("add-draft-quality-production.sql"));
  const usage=await installUsage(f);
  const {collectUsage}=await import("../src/ai-usage.ts");
  const background=[];
  const scope=()=>collectUsage({...cap({request:5}),HYPERDRIVE_WRITER:{connectionString:"mock"}},
    {waitUntil:p=>background.push(p)},async(_,run)=>f.as(()=>run(f.c)));
  const lost=scope();
  await duringReservation(f,"request",async()=>{},()=>f.create(f.task,{instruction:"会議の準備"},lost.env),125);
  const other=scope();
  assert.equal(byKind(await usage({...f.session,subject:f.other.subject},other.env),"request").today.count,0);
  other.flush();
  await Promise.all(background);
  const stored=()=>f.c.query("SELECT calls::int,input_bytes::int FROM ai_usage_request_pending WHERE user_id=$1",[f.owner.id]);
  const staged=(await stored()).rows[0];
  assert.equal(staged.calls,1);
  assert.ok(staged.input_bytes>0);
  const retry=scope();
  await usage(f.session,retry.env);
  retry.flush();
  await Promise.all(background);
  assert.deepEqual((await stored()).rows,[{calls:0,input_bytes:0}]);
  lost.flush();
  await Promise.all(background);
  const confirmed=byKind(await usage(),"request").today;
  assert.equal(confirmed.count,1);
  assert.equal(confirmed.input_bytes,staged.input_bytes);
  const late=scope();
  await duringReservation(f,"request",async()=>{},()=>f.create(f.task,{request_mode:"overnight"},late.env),125);
  assert.equal((await stored()).rows[0].calls,1);
  await deleteAccount(f.c,f.owner.subject);
  late.flush();
  await Promise.all(background);
  assert.equal((await stored()).rowCount,0);
  assert.equal((await f.c.query("SELECT FROM ai_usage_daily WHERE user_id=$1",[f.owner.id])).rowCount,0);
});
