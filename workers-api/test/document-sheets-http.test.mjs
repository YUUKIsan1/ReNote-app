import assert from 'node:assert/strict';
import test from 'node:test';
import {SignJWT} from 'jose';
import {createWorker} from '../src/index.ts';
import {DocumentConflictError} from '../src/documents.ts';
import {SheetConflictError} from '../src/document-sheets.ts';
const secret=crypto.randomUUID()+crypto.randomUUID();
const env={SUPABASE_URL:'https://sheets-fixture.supabase.co',SUPABASE_JWT_SECRET:secret,FRONTEND_URLS:'https://app.example'};
async function headers() {const token=await new SignJWT({role:'authenticated'}).setProtectedHeader({alg:'HS256'}).setSubject(crypto.randomUUID()).setIssuer(env.SUPABASE_URL+'/auth/v1').setAudience('authenticated').setExpirationTime('5m').sign(new TextEncoder().encode(secret));return {authorization:`Bearer ${token}`,origin:'https://app.example','content-type':'application/json'};}
const request=async(path,method='GET',input)=>new Request('https://api.example'+path,{method,headers:await headers(),...(input?{body:JSON.stringify({document:input})}:{})});
test('the existing Markdown export is authenticated and explicitly non-cacheable',async()=>{
 let calls=0;const worker=createWorker(async()=>({getDocumentMarkdown:async()=>{calls++;return{filename:'document-1.md',markdown:'# 日本語の資料\n\n保存済みの本文'}}}));
 const path='/api/v1/documents/1/markdown';
 assert.equal((await worker.fetch(new Request('https://api.example'+path),env)).status,401);assert.equal(calls,0);
 const response=await worker.fetch(await request(path),env);
 assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'private, no-store');
 assert.match((await response.json()).markdown,/日本語の資料/);assert.equal(calls,1);
});
test('capabilities are private and stay disabled without touching SQL when off',async()=>{
 let calls=0;const worker=createWorker(async()=>{calls++;return {getDocumentSheetCapabilities:async()=>({sheet_capabilities:{enabled:true}})}});
 assert.equal((await worker.fetch(new Request('https://api.example/api/v1/documents?capabilities=sheet'),env)).status,401);
 const off=await worker.fetch(await request('/api/v1/documents?capabilities=sheet'),env);assert.deepEqual(await off.json(),{sheet_capabilities:{enabled:false}});assert.equal(calls,0);
 const on=await worker.fetch(await request('/api/v1/documents?capabilities=sheet'),{...env,DOCUMENT_SHEETS_ENABLED:'true'});assert.equal(on.status,200);assert.equal(on.headers.get('cache-control'),'private, no-store');assert.equal(calls,1);
});
test('sheet create, detail and update use the existing Document routes and flag',async()=>{
 let savedKey,calls=0;const worker=createWorker(async()=>({
  createDocumentSheet:async(input,key)=>{calls++;savedKey=key;return new Response(JSON.stringify({document:{id:'1',content_format:'sheet'}}),{status:201});},
  getDocumentSheet:async()=>({document:{id:'1',content_format:'sheet'},sheet:{revision:0,data:{}}}),
  updateDocumentSheet:async()=>{throw new SheetConflictError();},
 }));
 const body={title:'A',content_format:'sheet',sheet:{}};
 assert.equal((await worker.fetch(await request('/api/v1/documents','POST',body),env)).status,503);assert.equal(calls,0);
 const req=await request('/api/v1/documents','POST',body),key=crypto.randomUUID();req.headers.set('Idempotency-Key',key);
 assert.equal((await worker.fetch(req,{...env,DOCUMENT_SHEETS_ENABLED:'true'})).status,201);assert.equal(savedKey,key);
 const detail=await worker.fetch(await request('/api/v1/documents/1?include=sheet'),{...env,DOCUMENT_SHEETS_ENABLED:'true'});assert.equal(detail.status,200);assert.equal(detail.headers.get('cache-control'),'private, no-store');
 const conflict=await worker.fetch(await request('/api/v1/documents/1','PATCH',{sheet:{}}),{...env,DOCUMENT_SHEETS_ENABLED:'true'});assert.equal(conflict.status,409);assert.equal((await conflict.json()).error.code,'sheet_revision_conflict');
});
test('sheet queries reject extra or duplicated query parameters',async()=>{
 const worker=createWorker(async()=>{assert.fail('invalid query must stop before DB')});
 for(const path of ['/api/v1/documents?capabilities=sheet&project_id=1','/api/v1/documents?capabilities=sheet&capabilities=sheet','/api/v1/documents/1?include=sheet&include=sheet']) assert.equal((await worker.fetch(await request(path),{...env,DOCUMENT_SHEETS_ENABLED:'true'})).status,400);
});
test('legacy page creation remains independent of sheet flags and schema',async()=>{
 let input;const worker=createWorker(async()=>({createDocument:async(value)=>{input=value;return {document:{id:'1',document_type:'draft'}};}}));
 const r=await worker.fetch(await request('/api/v1/documents','POST',{title:'ページ',document_type:'draft',excerpt:'本文'}),env);
 assert.equal(r.status,201);assert.equal(input.excerpt,'本文');assert.equal(input.content_format,undefined);
});

test('page optimistic conflict maps to 409 without returning private content',async()=>{
 const worker=createWorker(async()=>({updateDocument:async()=>{throw new DocumentConflictError();}}));
 const r=await worker.fetch(await request('/api/v1/documents/1','PATCH',{excerpt:'local',expected_updated_at:'2026-11-29T01:00:00.123456Z'}),env);
 assert.equal(r.status,409);assert.equal((await r.json()).error.code,'document_conflict');
});

test('operational sheet templates are empty, validated and within current limits',async()=>{
 const {createSheetTemplate,parseSheetData,SHEET_TEMPLATES}=await import('../../shared/document-sheet.ts');
 for(const {id} of SHEET_TEMPLATES){const data=createSheetTemplate(id);assert.deepEqual(parseSheetData(data),data);assert.equal(data.rows.length,0);assert.ok(data.columns.length<=20);}
 assert.deepEqual(createSheetTemplate('post-record').columns.map(c=>c.name),['投稿タイトル','ステータス','期日','投稿URL','メモ','企画','指標','自己採点','所要時間','累計本数']);
 assert.deepEqual(createSheetTemplate('shot-list').columns.map(c=>c.name),['項目名','ステータス','角度','距離','構図','メモ']);
 assert.deepEqual(createSheetTemplate('stories').columns.map(c=>c.name),['項目名','ステータス','期日','話題','メモ']);
});
