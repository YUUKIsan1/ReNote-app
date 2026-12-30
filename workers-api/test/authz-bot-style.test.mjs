// CI-only real PostgreSQL contract. Local execution deliberately skips without AUTHZ_TEST_DATABASE_URL.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {authzSchemaSql} from '../scripts/schema-source.mjs';
import {authzDbUrl,authzInitOnce,makeAuthzDb,seedUser,seedProject,seedDocument} from './helpers/authz-db.mjs';
import {deleteAccount} from '../src/account-writes.ts';
import {seedMemo, seedTask} from "./helpers/authz-db.mjs";
import {reviewBrowserBotRequest} from "../src/bot-inbox.ts";
import {createBrowserBotRequest, queryBotRequests} from "../src/bot-requests.ts";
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
async function fixture(t,role='renote_prod_workers_writer'){
 const {client:c}=await makeAuthzDb();await authzInitOnce(c,'public._bot_style_fixture','DROP SCHEMA public CASCADE; CREATE SCHEMA public;\n'+authzSchemaSql()+setup+chain.map(file).join('\n'));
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

async function contextFixture(t) {
  const f = await fixture(t);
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
  return {...f, scopes, read, received, create};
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
