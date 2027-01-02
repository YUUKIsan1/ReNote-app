import assert from 'node:assert/strict';
import test,{after} from 'node:test';
import {readFileSync} from 'node:fs';
import {makeAuthzDb,authzDbUrl,authzInitOnce,seedUser,seedProject} from './helpers/authz-db.mjs';
import {parseSheetData as parseSheetDataForTest,createSheetTemplate} from '../../shared/document-sheet.ts';
import {createDocumentSheet,readDocumentSheet,updateDocumentSheet,SheetConflictError} from '../src/document-sheets.ts';
import {DocumentNotFoundError,DocumentConflictError,DocumentValidationError,createDocument,queryDocumentShow,queryDocumentMarkdown,updateDocument,publishDocument} from '../src/documents.ts';
import {readDocumentRevisions} from '../src/document-revisions.ts';
import {SignJWT} from 'jose';
import {createWorker} from '../src/index.ts';
import {PostgresProjectReader} from '../src/projects.ts';
import {sheetCsv} from '../../shared/document-sheet.ts';
const sql = ['create-document-sheets-production.sql', 'add-content-protection-production.sql', 'create-document-revisions-production.sql']
  .map(name => readFileSync(new URL('../sql/' + name, import.meta.url), 'utf8')).join('\n');
let pool;after(async()=>{await pool?.end()});
async function fixture(t) {
 const f=await makeAuthzDb();pool=f.pool;const c=f.client;
 await authzInitOnce(c,'public._sheets_fixture',`DO $$ BEGIN IF to_regrole('renote_prod_workers_writer') IS NULL THEN CREATE ROLE renote_prod_workers_writer NOLOGIN; END IF; IF to_regrole('renote_prod_workers_reader') IS NULL THEN CREATE ROLE renote_prod_workers_reader NOLOGIN; END IF; END $$;
 GRANT USAGE ON SCHEMA public TO renote_prod_workers_writer,renote_prod_workers_reader;
 GRANT SELECT ON documents,projects,tasks,users TO renote_prod_workers_writer,renote_prod_workers_reader;
 GRANT INSERT(user_id,title,document_type,document_kind,post_format,publication_status,excerpt,project_id,slide_url,tags,ship_on,generated_at,created_at,updated_at) ON documents TO renote_prod_workers_writer;
 GRANT UPDATE(excerpt,updated_at,title,document_kind,publication_status,published_at,slug) ON documents TO renote_prod_workers_writer;
 GRANT DELETE ON documents TO renote_prod_workers_writer;
 GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO renote_prod_workers_writer;
 GRANT INSERT(user_id,anonymous_id,event_name,occurred_at,surface,properties,created_at) ON product_events TO renote_prod_workers_writer;
 GRANT SELECT,INSERT,UPDATE ON idempotency_keys TO renote_prod_workers_writer;\n${sql}`);
 const owner=await seedUser(c,'so'),other=await seedUser(c,'sx'),project=await seedProject(c,owner);
 await c.query('SET ROLE renote_prod_workers_writer');
 t.after(async()=>{await c.query('ROLLBACK');await c.query('RESET ROLE');c.release()});
 const create=async(data=createSheetTemplate('instagram'),key=crypto.randomUUID())=>{
  const r=await createDocumentSheet(c,owner,{title:'運用シート',content_format:'sheet',project_id:project,sheet:data},key);assert.equal(r.status,201);return r.json();
 };
 return {c,owner,other,project,create};
}
test('file export reads reject other users and Project members at the authenticated server and real SQL boundary',{skip:!authzDbUrl()},async t=>{
 const f=await fixture(t);
 await f.c.query('RESET ROLE');
 const member=await seedUser(f.c,'exportmember'),project=await seedProject(f.c,f.owner,'export-project',{memberIds:[member]});
 await f.c.query('SET ROLE renote_prod_workers_writer');
 const body='## 日本語の見出し\n\n- 一つ目\n- 二つ目\n\n```ts\nconst 件数 = 2\n```';
 const page=await createDocument(f.c,f.owner,{title:'日本語の資料',excerpt:body,project_id:project});
 const data=createSheetTemplate('custom');data.rows=[{id:crypto.randomUUID(),cells:{[data.columns[0].id]:'日本語, "引用"\r\n次の行'}}];
 const created=await createDocumentSheet(f.c,f.owner,{title:'日本語の表',content_format:'sheet',project_id:project,sheet:data},crypto.randomUUID());const sheet=await created.json();
 const secret=crypto.randomUUID()+crypto.randomUUID(),env={SUPABASE_URL:'https://export-fixture.supabase.co',SUPABASE_JWT_SECRET:secret,FRONTEND_URLS:'https://app.example',DOCUMENT_SHEETS_ENABLED:'true'};
 const subjects=new Map([f.owner,member,f.other].map(id=>[crypto.randomUUID(),id]));let reads=0;
 const worker=createWorker(async(_env,session)=>{reads++;assert.ok(subjects.has(session.subject));return new PostgresProjectReader(f.c,subjects.get(session.subject))});
 const paths=[`/api/v1/documents/${page.document.id}/markdown`,`/api/v1/documents/${sheet.document.id}?include=sheet`];
 for(const path of paths){assert.equal((await worker.fetch(new Request('https://api.example'+path),env)).status,401)}assert.equal(reads,0);
 for(const [subject,userId] of subjects){
  const token=await new SignJWT({role:'authenticated'}).setProtectedHeader({alg:'HS256'}).setSubject(subject).setIssuer(env.SUPABASE_URL+'/auth/v1').setAudience('authenticated').setExpirationTime('5m').sign(new TextEncoder().encode(secret));
  for(const path of paths){
   const response=await worker.fetch(new Request('https://api.example'+path,{headers:{authorization:`Bearer ${token}`}}),env),payload=await response.json();
   assert.equal(response.status,userId===f.owner?200:404);
   if(userId!==f.owner){assert.doesNotMatch(JSON.stringify(payload),/日本語|引用|件数/);continue}
   assert.equal(response.headers.get('cache-control'),'private, no-store');
   if(path.endsWith('/markdown')){assert.ok(payload.markdown.includes(body));assert.equal(payload.filename,`document-${page.document.id}.md`)}
   else {assert.deepEqual(payload.sheet.data,parseSheetDataForTest(data));assert.ok(sheetCsv(payload.sheet.data).includes('日本語, ""引用""\r\n次の行'))}
  }
 }
 await assert.rejects(queryDocumentMarkdown(f.c,f.other,page.document.id),e=>e instanceof DocumentNotFoundError);
});
test('sheet create replay, owner read and revision updates use real roles',{skip:!authzDbUrl()},async t=>{
 const f=await fixture(t),data=createSheetTemplate('instagram'),key=crypto.randomUUID();
 const saved=await f.create(data,key),again=await f.create(data,key);
 assert.equal(saved.document.id,again.document.id);assert.equal(saved.document.content_format,'sheet');
 assert.equal(saved.sheet.revision,0);
 const events=await pool.query("SELECT properties FROM product_events WHERE user_id=$1 AND event_name='document_saved'",[f.owner]);
 assert.deepEqual(events.rows,[{properties:{document_id:saved.document.id,project_id:f.project,save_kind:'content'}}]);
 await assert.rejects(readDocumentSheet(f.c,f.other,saved.document.id),e=>e instanceof DocumentNotFoundError);
 const column=data.columns[0];data.rows.push({id:crypto.randomUUID(),cells:{[column.id]:'初回の投稿'}});
 const body={sheet:data,sheet_revision:0,client_operation_id:crypto.randomUUID()};
 const updated=await updateDocumentSheet(f.c,f.owner,saved.document.id,body);
 assert.equal(updated.sheet.revision,1);assert.ok(updated.document.body.includes('初回の投稿'));
 const replay=await updateDocumentSheet(f.c,f.owner,saved.document.id,body);assert.equal(replay.sheet.revision,1);assert.equal(replay.replayed,true);
 await assert.rejects(updateDocumentSheet(f.c,f.owner,saved.document.id,{...body,client_operation_id:crypto.randomUUID()}),e=>e instanceof SheetConflictError);
 await f.c.query('SET ROLE renote_prod_workers_reader');
 assert.equal((await readDocumentSheet(f.c,f.owner,saved.document.id)).sheet.data.rows.length,1);
});
test('operation UUID case variants replay the same save without an extra revision',{skip:!authzDbUrl()},async t=>{
 const f=await fixture(t),saved=await f.create(),data=createSheetTemplate('custom');
 data.rows=[{id:crypto.randomUUID(),cells:{[data.columns[0].id]:'再送の確認'}}];
 const operation='ABCDEF12-ABCD-4ABC-8ABC-ABCDEF123456';
 const body={sheet:data,sheet_revision:0,client_operation_id:operation};
 const updated=await updateDocumentSheet(f.c,f.owner,saved.document.id,body);
 assert.equal(updated.sheet.revision,1);assert.equal(updated.replayed,false);
 for(const variant of [operation,operation.toLowerCase(),'AbCdEf12-aBcD-4aBc-8aBc-aBcDeF123456']) {
  const replay=await updateDocumentSheet(f.c,f.owner,saved.document.id,{...body,client_operation_id:variant});
  assert.equal(replay.replayed,true);assert.equal(replay.sheet.revision,1);assert.deepEqual(replay.sheet.data,updated.sheet.data);
 }
 const changed=structuredClone(data);changed.rows[0].cells[changed.columns[0].id]='異なる内容';
 await assert.rejects(updateDocumentSheet(f.c,f.owner,saved.document.id,{...body,sheet:changed}),e=>e instanceof SheetConflictError);
 const next=await updateDocumentSheet(f.c,f.owner,saved.document.id,{sheet:changed,sheet_revision:1,client_operation_id:'FEDCBA98-FEDC-4FED-8FED-FEDCBA987654'});
 assert.equal(next.sheet.revision,2);assert.equal(next.replayed,false);
 const replay=await updateDocumentSheet(f.c,f.owner,saved.document.id,{sheet:changed,sheet_revision:1,client_operation_id:'fedcba98-fedc-4fed-8fed-fedcba987654'});
 assert.equal(replay.sheet.revision,2);assert.equal(replay.replayed,true);
});
test('private sheet RLS and immutable IDs deny missing context and reader writes',{skip:!authzDbUrl()},async t=>{
 const f=await fixture(t),saved=await f.create(),doc=saved.document.id;
 await f.c.query('RESET ROLE');
 await f.c.query('DROP POLICY IF EXISTS sheet_test_permissive ON document_sheets');
 await f.c.query('CREATE POLICY sheet_test_permissive ON document_sheets FOR ALL TO renote_prod_workers_writer USING(true) WITH CHECK(true)');
 await f.c.query('SET ROLE renote_prod_workers_writer');
 assert.equal((await f.c.query('SELECT * FROM document_sheets')).rows.length,0);
 await f.c.query('BEGIN');await f.c.query("SELECT set_config('renote.sheet_user_id',$1,true)",[f.other]);
 assert.equal((await f.c.query('SELECT * FROM document_sheets WHERE document_id=$1',[doc])).rows.length,0);await f.c.query('ROLLBACK');
 await assert.rejects(f.c.query('UPDATE document_sheets SET user_id=$2 WHERE document_id=$1',[doc,f.other]),e=>e.code==='42501');
 await assert.rejects(updateDocument(f.c,f.owner,doc,{excerpt:'上書き不可'}),e=>e instanceof DocumentValidationError);
 await assert.rejects(publishDocument(f.c,f.owner,doc),e=>e instanceof DocumentValidationError);
 await f.c.query('SET ROLE renote_prod_workers_reader');
 await assert.rejects(f.c.query('UPDATE document_sheets SET revision=revision+1 WHERE document_id=$1',[doc]),e=>e.code==='42501');
});
test('invalid cells, foreign Project and mass assignment never create a sheet',{skip:!authzDbUrl()},async t=>{
 const f=await fixture(t),sheet=createSheetTemplate('custom');
 await assert.rejects(createDocumentSheet(f.c,f.owner,{title:'A',content_format:'sheet',sheet,user_id:f.other},crypto.randomUUID()),e=>e instanceof DocumentValidationError);
 await assert.rejects(createDocumentSheet(f.c,f.owner,{title:'A',content_format:'sheet',sheet,project_id:'9223372036854775806'},crypto.randomUUID()));
});

test('concurrent saves keep one revision and Document deletion cascades without sheet DELETE grants',{skip:!authzDbUrl()},async t=>{
 const f=await fixture(t),saved=await f.create(),doc=saved.document.id;
 const a=await pool.connect(),b=await pool.connect();
 t.after(async()=>{for(const c of [a,b]) {await c.query('ROLLBACK');await c.query('RESET ROLE');c.release();}});
 await a.query('SET ROLE renote_prod_workers_writer');await b.query('SET ROLE renote_prod_workers_writer');
 const body=name=>{const data=createSheetTemplate('custom');data.rows=[{id:crypto.randomUUID(),cells:{[data.columns[0].id]:name}}];return {sheet:data,sheet_revision:0,client_operation_id:crypto.randomUUID()};};
 const results=await Promise.allSettled([updateDocumentSheet(a,f.owner,doc,body('A')),updateDocumentSheet(b,f.owner,doc,body('B'))]);
 assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
 assert.equal(results.filter(r=>r.status==='rejected' && r.reason instanceof SheetConflictError).length,1);
 assert.equal((await readDocumentSheet(f.c,f.owner,doc)).sheet.revision,1);
 await f.c.query('DELETE FROM documents WHERE id=$1 AND user_id=$2',[doc,f.owner]);
 await f.c.query('RESET ROLE');
 assert.equal((await f.c.query('SELECT count(*)::int AS n FROM document_sheets WHERE document_id=$1',[doc])).rows[0].n,0);
});

test('page version CAS is atomic at microsecond precision and rejects foreign owners',{skip:!authzDbUrl()},async t=>{
 const f=await fixture(t);
 await f.c.query('RESET ROLE');
 // Exercise the existing production write surface; no schema changes.
 await f.c.query('GRANT UPDATE(document_type,document_kind,post_format,excerpt,slide_url,project_id,tags,closed_at,ship_on) ON documents TO renote_prod_workers_writer');
 await f.c.query('SET ROLE renote_prod_workers_writer');
 const created=await createDocument(f.c,f.owner,{title:'Page',excerpt:'original'}),doc=created.document.id;
 const detail=await queryDocumentShow(f.c,f.owner,doc),version=detail.document.updated_at;
 assert.match(version,/\.\d{6}Z$/);
 await assert.rejects(updateDocument(f.c,f.other,doc,{excerpt:'foreign',expected_updated_at:version}),e=>e instanceof DocumentNotFoundError);
 const a=await pool.connect(),b=await pool.connect();
 t.after(async()=>{for(const c of [a,b]){await c.query('ROLLBACK');await c.query('RESET ROLE');c.release()}});
 await a.query('SET ROLE renote_prod_workers_writer');await b.query('SET ROLE renote_prod_workers_writer');
 const results=await Promise.allSettled([updateDocument(a,f.owner,doc,{excerpt:'A',expected_updated_at:version}),updateDocument(b,f.owner,doc,{excerpt:'B',expected_updated_at:version})]);
 assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
 assert.equal(results.filter(r=>r.status==='rejected'&&r.reason instanceof DocumentConflictError).length,1);
 const latest=await queryDocumentShow(f.c,f.owner,doc);assert.notEqual(latest.document.updated_at,version);
 assert.ok(['A','B'].includes(latest.document.body));
 const history = await readDocumentRevisions(f.c, f.owner, doc);
 assert.deepEqual(history.revisions.map(r => [r.source, r.excerpt_preview]), [['manual', 'original']]);
});

test('operational templates persist with empty rows and remain private',{skip:!authzDbUrl()},async t=>{
 const f=await fixture(t);
 for(const kind of ['post-record','shot-list','stories']){
  const data=createSheetTemplate(kind),saved=await f.create(data);
  const read=await readDocumentSheet(f.c,f.owner,saved.document.id);assert.deepEqual(read.sheet.data,data);
  await assert.rejects(publishDocument(f.c,f.owner,saved.document.id),e=>e instanceof DocumentValidationError);
 }
});

test('row references save and reopen, while foreign owners, Projects and deleted IDs reject',{skip:!authzDbUrl()},async t=>{
 const {withSheetRowLinks}=await import('../../shared/document-sheet.ts');
 const f=await fixture(t),saved=await f.create(),sheet=createSheetTemplate('post-record');
 sheet.rows=[{id:crypto.randomUUID(),cells:{[sheet.columns[0].id]:'企画'}}];
 await f.c.query('RESET ROLE');
 const doc=await f.c.query("INSERT INTO documents(user_id,project_id,title,document_type,document_kind,post_format,publication_status,excerpt,generated_at,created_at,updated_at) VALUES($1,$2,'台本','draft','knowledge','article','draft','本文',NOW(),NOW(),NOW()) RETURNING id::text",[f.owner,f.project]);
 const task=await f.c.query("INSERT INTO tasks(user_id,project_id,title,status,delegation_type,created_at,updated_at) VALUES($1,$2,'制作','pending','draft',NOW(),NOW()) RETURNING id::text",[f.owner,f.project]);
 const foreignProject=await seedProject(f.c,f.owner),otherProject=await seedProject(f.c,f.other);
 const makeForeign=async(owner,project)=> (await f.c.query("INSERT INTO documents(user_id,project_id,title,document_type,document_kind,post_format,publication_status,excerpt,generated_at,created_at,updated_at) VALUES($1,$2,'不可','draft','knowledge','article','draft','秘密',NOW(),NOW(),NOW()) RETURNING id::text",[owner,project])).rows[0].id;
 const wrongProject=await makeForeign(f.owner,foreignProject),wrongOwner=await makeForeign(f.other,otherProject),wrongOwnerSameProject=await makeForeign(f.other,f.project);
 const foreignTask=await f.c.query("INSERT INTO tasks(user_id,project_id,title,status,delegation_type,created_at,updated_at) VALUES($1,$2,'不可','pending','draft',NOW(),NOW()) RETURNING id::text",[f.other,f.project]);
 await f.c.query('SET ROLE renote_prod_workers_writer');
 const origin='https://app.example',data=withSheetRowLinks(sheet,sheet.rows[0].id,doc.rows[0].id,task.rows[0].id,origin);
 await updateDocumentSheet(f.c,f.owner,saved.document.id,{sheet:data,sheet_revision:0,client_operation_id:crypto.randomUUID()},[origin]);
 assert.deepEqual((await readDocumentSheet(f.c,f.owner,saved.document.id)).sheet.data,parseSheetDataForTest(data));
 for(const invalid of [wrongProject,wrongOwner,wrongOwnerSameProject,'9223372036854775806']) {
  const bad=withSheetRowLinks(sheet,sheet.rows[0].id,invalid,'',origin);
  await assert.rejects(updateDocumentSheet(f.c,f.owner,saved.document.id,{sheet:bad,sheet_revision:1,client_operation_id:crypto.randomUUID()},[origin]),e=>e instanceof DocumentValidationError);
 }
 const badTask=withSheetRowLinks(sheet,sheet.rows[0].id,'',foreignTask.rows[0].id,origin);
 await assert.rejects(updateDocumentSheet(f.c,f.owner,saved.document.id,{sheet:badTask,sheet_revision:1,client_operation_id:crypto.randomUUID()},[origin]),e=>e instanceof DocumentValidationError);
 await f.c.query('RESET ROLE');await f.c.query('DELETE FROM documents WHERE id=$1',[doc.rows[0].id]);await f.c.query('SET ROLE renote_prod_workers_writer');
 await assert.rejects(updateDocumentSheet(f.c,f.owner,saved.document.id,{sheet:data,sheet_revision:1,client_operation_id:crypto.randomUUID()},[origin]),e=>e instanceof DocumentValidationError);
 const cleared=withSheetRowLinks(data,sheet.rows[0].id,'',task.rows[0].id,origin);
 await updateDocumentSheet(f.c,f.owner,saved.document.id,{sheet:cleared,sheet_revision:1,client_operation_id:crypto.randomUUID()},[origin]);
});
