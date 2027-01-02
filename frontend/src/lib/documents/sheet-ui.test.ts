import assert from 'node:assert/strict'
import {test,after} from 'node:test'
import { setPostsEnabled } from "../../../test/posts-flag.ts"
import {createRequire} from 'node:module'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
const frontend=fileURLToPath(new URL('../../../',import.meta.url)),req=createRequire(join(frontend,'package.json'))
const {build,stop}=req('esbuild'),{Window}=req('happy-dom'),dir=mkdtempSync(join(tmpdir(),'renote-sheet-ui-'))
const mocks={
 '@/lib/documents/events':"export const useDocumentListRevision=()=>0;export const notifyDocumentsChanged=()=>{}",
 '@/components/sheets/SheetBotRequests':"import React from 'react';export function SheetBotRequests(props){globalThis.__sheetUI.botProps=props;return null}",
 'next/link':"import React from 'react';export default function Link({children,...props}){return <a {...props}>{children}</a>}",
 'next/navigation':"export const useRouter=()=>({push:path=>globalThis.__sheetUI.paths.push(path)});export const usePathname=()=>'/documents/1';export const useSearchParams=()=>new URLSearchParams()",
 '@/lib/api/client':"export class ApiException extends Error{constructor(status,error){super(error.message);this.status=status;this.error=error}};export const apiFetchForOwner=(...args)=>globalThis.__sheetUI.api(...args);export const readFreshBrowserSessionUserId=async()=>globalThis.__sheetUI.owner",
 '@/lib/supabase/client':"export const createSupabaseBrowserClient=()=>({auth:{onAuthStateChange(cb){globalThis.__sheetUI.listeners.add(cb);return {data:{subscription:{unsubscribe(){globalThis.__sheetUI.listeners.delete(cb)}}}}}}})",
 '@/lib/pwa/online-status':"export const useIsOffline=()=>globalThis.__sheetUI.offline??false",
 '@/components/common/ConfirmDialogProvider':"export const useConfirmDialog=()=>async options=>{globalThis.__sheetUI.confirmations.push(options);return globalThis.__sheetUI.confirm}",
 '@/lib/api/projects':"export const fetchProjects=async()=>[{id:'41',name:'試験Project'}]",
 '@/lib/api/documents':"export const createDocument=()=>{throw Error('not used')};export const fetchDocumentPage=async()=>({documents:[],next_cursor:null})",
 '@/components/documents/DocumentBodyEditor':"import React from'react';export const DocumentBodyEditor=()=>React.createElement('textarea',{'aria-label':'本文'})",
 '@/components/documents/DocumentEditToolbar':"export const DocumentEditToolbar=()=>null;export const useUnsavedChangesGuard=(dirty,key,value)=>{globalThis.__sheetUI.backup={dirty,key,value};return {markSaved(){}}};export const readUnsavedDraftRecord=async()=>null;export const readUnsavedDraft=key=>globalThis.__sheetUI.draft(key);export const clearUnsavedDraft=key=>globalThis.__sheetUI.clears.push(key)",
}
await build({absWorkingDir:frontend,outfile:join(dir,'fixture.cjs'),platform:'node',format:'cjs',bundle:true,logLevel:'silent',stdin:{resolveDir:frontend,loader:'tsx',contents:`export{act,createElement}from'react';export{createRoot}from'react-dom/client';export{DocumentSheetClient}from'./src/components/sheets/DocumentSheetClient';export{NewSheetClient}from'./src/components/sheets/NewSheetClient';export{NewDocumentClient}from'./src/components/documents/NewDocumentClient';export{SheetCreateLink}from'./src/components/sheets/SheetCreateLink';export{DocumentsClient}from'./src/components/documents/DocumentsClient';export{default as NewDocumentPage}from'./src/app/documents/new/page';export{createSheetTemplate,SHEET_LINK_COLUMNS}from'../shared/document-sheet.ts';export{ApiException}from'@/lib/api/client'`},plugins:[{name:'mock',setup(b){b.onResolve({filter:/^(react|react-dom)(\/.*)?$/},a=>({path:req.resolve(a.path),external:true}));b.onResolve({filter:/.*/},a=>Object.hasOwn(mocks,a.path)?{path:a.path,namespace:'mock'}:undefined);b.onLoad({filter:/.*/,namespace:'mock'},a=>({contents:mocks[a.path],loader:'tsx'}));}}]})
const win=new Window({url:'https://app.example/documents/1'});for(const n of ['window','document','navigator','Node','Element','HTMLElement','HTMLInputElement','HTMLTextAreaElement','Event','KeyboardEvent','MouseEvent'])Object.defineProperty(globalThis,n,{configurable:true,value:n==='window'?win:win[n]});globalThis.IS_REACT_ACT_ENVIRONMENT=true
const {act,createElement,createRoot,DocumentSheetClient,NewSheetClient,NewDocumentClient,SheetCreateLink,DocumentsClient,NewDocumentPage,createSheetTemplate,SHEET_LINK_COLUMNS,ApiException}=createRequire(import.meta.url)(join(dir,'fixture.cjs'))
after(()=>{stop();win.happyDOM.close();rmSync(dir,{recursive:true,force:true})})
function deferred(){let resolve;const promise=new Promise(r=>{resolve=r});return {promise,resolve}}
async function fixture(t,mode='sheet',configure=()=>{},props={}){
 const data=createSheetTemplate('instagram'),row={id:crypto.randomUUID(),cells:Object.fromEntries(data.columns.map(c=>[c.id,c.role==='title'?'投稿案':c.role==='status'?'未着手':null]))};data.rows=[row]
 const s={owner:'owner-a',listeners:new Set(),paths:[],calls:[],clears:[],confirm:true,confirmations:[],draft:async()=>null,data,revision:0,fail:false,capability:true,doc:{id:'1',title:'運用シート',content_format:'sheet',project:{id:'41',name:'試験Project'},body:'本文の控え',excerpt:'本文の控え',closed_at:null}}
 s.api=async(path,owner,options={})=>{s.calls.push({path,owner,options});if(path.includes('capabilities'))return s.capability===undefined?{documents:[]}:{sheet_capabilities:{enabled:s.capability}};if(path.startsWith('/api/v1/documents?'))return {documents:[{id:'2',title:'台本'}],next_cursor:null};if(path.startsWith('/api/v1/projects/41/tasks'))return {tasks:[{id:'3',title:'制作Task',can_link_from_sheet:true},{id:'4',title:'他人のTask',can_link_from_sheet:false}],next_cursor:null};if(path==='/api/v1/projects')return {projects:[{id:'41',name:'試験Project'}]};if(options.method==='POST')return {document:s.doc,sheet:{data:JSON.parse(options.body).document.sheet,revision:0}};if(options.method==='PATCH'){if(s.fail)throw Error('接続を確認して再試行してください');const body=JSON.parse(options.body).document;s.data=body.sheet;s.revision++;return {document:s.doc,sheet:{data:s.data,revision:s.revision}}}return {document:s.doc,sheet:{data:s.data,revision:s.revision}}};configure(s);globalThis.__sheetUI=s
 const container=document.createElement('div');document.body.append(container);const root=createRoot(container)
 await act(async()=>root.render(createElement(mode==='list'?DocumentsClient:mode==='page'?NewDocumentClient:mode==='entry'?SheetCreateLink:mode==='new'?NewSheetClient:DocumentSheetClient,mode==='new'||mode==='page'?{initialProjectId:'41',returnToProject:true,...props}:mode==='entry'?{projectId:'41',returnToProject:true,children:'スプシを作成'}:{documentId:'1',embedded:mode==='embedded',...(mode==='owned'?{owner:'owner-a'}:{})})))
 t.after(async()=>{await act(async()=>root.unmount());container.remove()})
 const flush=()=>act(async()=>{await new Promise(r=>setTimeout(r,10))})
 const click=async name=>{const button=[...document.querySelectorAll('button')].find(b=>b.textContent===name);assert.ok(button,name);await act(async()=>button.click());await flush()}
 const input=async(el,value)=>{assert.ok(el);await act(async()=>{const proto=el.tagName==='TEXTAREA'?win.HTMLTextAreaElement.prototype:el.tagName==='SELECT'?win.HTMLSelectElement.prototype:win.HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(el,value);el.dispatchEvent(new win.Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}))})}
 const settle=()=>act(async()=>{await new Promise(r=>setTimeout(r,720))})
 return {s,container,flush,click,input,settle}
}
test('old Worker capability omission disables only sheet creation',async t=>{
 const f=await fixture(t,'new',s=>{s.capability=undefined});assert.match(f.container.textContent,/スプシは準備中/);assert.equal(f.container.querySelector('button[type=submit]').disabled,true);assert.ok(f.container.querySelector('a[href="/documents/new?project_id=41&return_to=project"]'));assert.equal(f.s.calls.some(c=>c.options.method==='POST'),false)
})
test('new sheet has no sample rows and creates once with Project context and a stable key',async t=>{
 const f=await fixture(t,'new');const title=f.container.querySelector('input[placeholder="例：インスタ運用管理"]');assert.equal(title.value,'');await f.input(title,'私の運用');await f.click('スプシを作成する');const posts=f.s.calls.filter(c=>c.options.method==='POST');assert.equal(posts.length,1);const payload=JSON.parse(posts[0].options.body).document;assert.equal(payload.project_id,'41');assert.equal(payload.sheet.rows.length,0);assert.equal(payload.content_format,'sheet');assert.equal(payload.sheet.columns.length,5);assert.match(posts[0].options.headers['Idempotency-Key'],/^[0-9a-f-]{36}$/);assert.deepEqual(f.s.paths,['/projects/41?view=documents&document=1']);assert.ok(f.s.calls.every(c=>c.owner==='owner-a'))
})
test('add row and change status update the actual sheet and counts after ACK',async t=>{
 const f=await fixture(t);assert.equal(f.container.querySelectorAll('tbody tr').length,1);await f.input(f.container.querySelector('input[aria-label="新しい行の項目名"]'),'二つ目');await f.click('行を追加');assert.equal(f.container.querySelectorAll('tbody tr').length,2);await f.settle();assert.match(f.container.textContent,/自動保存済み/);const select=f.container.querySelector('select[aria-label="ステータス：二つ目"]');await f.input(select,'完了');await f.settle();const calls=f.s.calls.filter(c=>c.options.method==='PATCH');assert.equal(calls.length,2);assert.equal(JSON.parse(calls[1].options.body).document.sheet_revision,1);assert.equal(f.s.data.rows[1].cells[f.s.data.columns.find(c=>c.role==='status').id],'完了');assert.match(f.container.querySelector('[aria-label="件数サマリ"]').textContent,/完了 1/)
})
test('failed autosave retains rows and exposes retry instead of claiming saved',async t=>{
 const f=await fixture(t,'sheet',s=>{s.fail=true});await f.input(f.container.querySelector('input[aria-label="新しい行の項目名"]'),'未保存');await f.click('行を追加');await f.settle();assert.match(f.container.textContent,/保存できていません/);assert.equal(f.container.querySelectorAll('tbody tr').length,2);assert.doesNotMatch(f.container.textContent,/自動保存済み/);f.s.fail=false;await f.click('もう一度試す');assert.match(f.container.textContent,/自動保存済み/);const calls=f.s.calls.filter(c=>c.options.method==='PATCH');assert.deepEqual(calls[0].options,calls[1].options)
})
test('missing sheet DTO falls back to the saved Markdown without editable cells',async t=>{
 const f=await fixture(t,'sheet',s=>{const api=s.api;s.api=(p,o,i)=>p.includes('include=sheet')?Promise.resolve({document:{...s.doc,content_format:undefined}}):api(p,o,i)});await f.flush();assert.match(f.container.textContent,/本文の控え/);assert.match(f.container.textContent,/表の編集準備ができていません/);assert.equal(Boolean(f.container.querySelector('table')),false)
})
test('async backup is offered before cleanup and a valid matching revision can restore',async t=>{
 const pending=deferred();const f=await fixture(t,'sheet',s=>{s.draft=()=>pending.promise});assert.equal(f.s.clears.length,0);const data=structuredClone(f.s.data);data.rows[0].cells[data.columns[0].id]='端末の変更';await act(async()=>pending.resolve({data,revision:0}));assert.match(f.container.textContent,/この端末に未保存の変更が残っています/);assert.equal(f.s.clears.length,0);await f.click('変更を復元する');await f.settle();assert.equal(f.s.data.rows[0].cells[data.columns[0].id],'端末の変更')
})
test('column editor adds typed columns and protects the title column',async t=>{
 const f=await fixture(t);await f.click('列を編集');assert.equal(document.querySelectorAll('fieldset').length,5);await f.click('＋ 列を追加');const fields=[...document.querySelectorAll('fieldset')];assert.equal(fields.length,6);await f.input(fields[5].querySelector('input'),'確認数');await f.input(fields[5].querySelector('select'),'number');assert.equal(Boolean(fields[0].querySelector('button')),false);await f.click('列を保存');await f.settle();assert.equal(f.s.data.columns.length,6);assert.deepEqual({...f.s.data.columns[5],id:'id'},{id:'id',name:'確認数',type:'number'});assert.equal(f.container.querySelectorAll('th').length,6)
})
test('owner switch discards a late read from the previous owner',async t=>{
 const pending=deferred();let prior;const f=await fixture(t,'sheet',s=>{const api=s.api;prior=structuredClone({document:s.doc,sheet:{data:s.data,revision:0}});s.api=(p,o,i)=>o==='owner-a'&&p.includes('include=sheet')?pending.promise:api(p,o,i)});f.s.owner='owner-b';f.s.doc={...f.s.doc,title:'別ownerのシート'};await act(async()=>{for(const cb of f.s.listeners)cb('SIGNED_IN',{user:{id:'owner-b'}})});await f.flush();await act(async()=>pending.resolve(prior));assert.match(f.container.textContent,/別ownerのシート/);assert.doesNotMatch(f.container.textContent,/運用シート/)
})
test('invalid cell URL never renders a link and cannot be acknowledged as saved',async t=>{
 const f=await fixture(t);const url=f.container.querySelector('input[aria-label="投稿URL：投稿案"]');await f.input(url,'javascript:alert(1)');await act(async()=>{url.dispatchEvent(new win.FocusEvent('focusout',{bubbles:true}))});await f.settle();assert.equal(Boolean(f.container.querySelector('a[href^="javascript:"]')),false);assert.match(f.container.textContent,/保存できていません/);assert.equal(f.s.calls.some(c=>c.options.method==='PATCH'),false)
})
test('ACK for a different Document keeps the current edits unsaved',async t=>{
 const f=await fixture(t,'sheet',s=>{const api=s.api;s.api=async(p,o,i)=>{const result=await api(p,o,i);return i?.method==='PATCH'?{...result,document:{...result.document,id:'999'}}:result}});await f.input(f.container.querySelector('input[aria-label="新しい行の項目名"]'),'手元に残す');await f.click('行を追加');await f.settle();assert.match(f.container.textContent,/保存できていません/);assert.equal(f.container.querySelectorAll('tbody tr').length,2)
})

test('normal page creation hides sheet entry for disabled capabilities',async t=>{
 const f=await fixture(t,'page',s=>{s.capability=false});assert.equal(Boolean(f.container.querySelector('a[href*="format=sheet"]')),false);assert.ok(f.container.querySelector('input'));assert.match(f.container.textContent,/作成する/)
})
test('normal page creation shows the enabled sheet entry with Project context',async t=>{
 const f=await fixture(t,'page');await f.flush();assert.equal(f.container.querySelector('a[href*="format=sheet"]').getAttribute('href'),'/documents/new?project_id=41&return_to=project&format=sheet')
})
test('capability failure leaves the optional entry hidden',async t=>{
 const f=await fixture(t,'entry',s=>{s.api=async()=>{throw Error('unavailable')}});assert.equal(Boolean(f.container.querySelector('a')),false)
})
test('an owner switch cannot expose an earlier account capability response',async t=>{
 const pending=deferred();const f=await fixture(t,'entry',s=>{s.api=(_p,o)=>o==='owner-a'?pending.promise:Promise.resolve({sheet_capabilities:{enabled:false}})});f.s.owner='owner-b';await act(async()=>{for(const cb of f.s.listeners)cb('SIGNED_IN',{user:{id:'owner-b'}})});await act(async()=>pending.resolve({sheet_capabilities:{enabled:true}}));assert.equal(Boolean(f.container.querySelector('a')),false)
})

test('normal page creation keeps its action when a legacy Worker omits capabilities',async t=>{
 const f=await fixture(t,'page',s=>{s.capability=undefined});assert.equal(Boolean(f.container.querySelector('a[href*="format=sheet"]')),false);assert.match(f.container.textContent,/作成する/)
})


test('all operational templates create empty persisted column definitions',async t=>{
 const f=await fixture(t,'new');await f.input(f.container.querySelector('input[placeholder="例：インスタ運用管理"]'),'運用記録');
 for(const kind of ['post-record','shot-list','stories']){
  const radio=f.container.querySelector(`input[value="${kind}"]`);await act(async()=>radio.click());
  assert.equal(radio.checked,true);
 }
 await f.click('スプシを作成する');const body=JSON.parse(f.s.calls.find(c=>c.options.method==='POST').options.body).document;
 assert.deepEqual(body.sheet.columns.map(c=>c.name),['項目名','ステータス','期日','話題','メモ']);assert.deepEqual(body.sheet.rows,[])
})
test('CSV copy exports owned rows and refuses an account mismatch',async t=>{
 const copied=[];Object.defineProperty(win.navigator,'clipboard',{configurable:true,value:{writeText:async text=>copied.push(text)}})
 const f=await fixture(t);await f.click('CSVをコピー');assert.ok(copied[0].includes('投稿案'));assert.ok(copied[0].includes('投稿URL'));
 f.s.owner='different-owner';await f.click('CSVをコピー');assert.equal(copied.length,1);assert.match(f.container.textContent,/CSVを書き出せませんでした/)
})
test('CSV export rechecks server ownership even when an editable sheet is already loaded',async t=>{
 const copied=[];Object.defineProperty(win.navigator,'clipboard',{configurable:true,value:{writeText:async text=>copied.push(text)}})
 const f=await fixture(t),api=f.s.api,reads=f.s.calls.length
 f.s.api=(path,owner,options)=>path.includes('include=sheet')?Promise.reject(new Error('not found')):api(path,owner,options)
 await f.click('CSVをコピー')
 assert.equal(copied.length,0)
 assert.match(f.container.textContent,/CSVを書き出せませんでした/)
 assert.match(f.container.textContent,/サーバーで.*確認|サーバーでの確認/)
 assert.equal(f.s.calls.slice(reads).some(c=>c.options.method==='POST'||c.options.method==='PATCH'),false)
})
test('an owner change while CSV authorization is pending cannot expose the previous sheet',async t=>{
 const copied=[];Object.defineProperty(win.navigator,'clipboard',{configurable:true,value:{writeText:async text=>copied.push(text)}})
 const f=await fixture(t),gate=deferred(),response={document:f.s.doc,sheet:{data:f.s.data,revision:f.s.revision}}
 const api=f.s.api;let authorizationReads=0
 f.s.api=(path,owner,options)=>path.includes('include=sheet')?(authorizationReads++,gate.promise):api(path,owner,options)
 await f.click('CSVをコピー')
 assert.equal(authorizationReads,1)
 f.s.owner='owner-b'
 await act(async()=>gate.resolve(response));await f.flush()
 assert.equal(copied.length,0)
})
for(const failure of ['bad-data','unavailable'])test(`CSV ${failure} shows a server-check error without discarding local cells`,async t=>{
 const copied=[];Object.defineProperty(win.navigator,'clipboard',{configurable:true,value:{writeText:async text=>copied.push(text)}})
 const f=await fixture(t),api=f.s.api
 f.s.api=(path,owner,options)=>path.includes('include=sheet')?(failure==='bad-data'?Promise.resolve({document:f.s.doc,sheet:{revision:0,data:{...f.s.data,columns:[]}}}):Promise.reject(new ApiException(503,{code:'unavailable',message:'unavailable'}))):api(path,owner,options)
 await f.click('CSVをコピー')
 assert.equal(copied.length,0);assert.ok(f.container.querySelector('table'));assert.match(f.container.textContent,/サーバーで.*確認|サーバーでの確認/)
})
test('CSV clipboard refusal suggests downloading instead of reporting a server failure',async t=>{
 Object.defineProperty(win.navigator,'clipboard',{configurable:true,value:{writeText:async()=>{throw Error('clipboard denied')}}})
 const f=await fixture(t);await f.click('CSVをコピー')
 assert.match(f.container.textContent,/CSVをコピーできませんでした。ダウンロードをお試しください/)
 assert.doesNotMatch(f.container.textContent,/サーバーで.*確認/);assert.ok(f.container.querySelector('table'))
})
for (const enabled of [false, true]) test(`新規文書の公開案内とシートの関連候補 (${enabled})`, async t => {
  setPostsEnabled(t, enabled)
  const page = await fixture(t, "page")
  assert.equal(page.container.textContent.includes("承認して公開"), enabled)
  const f = await fixture(t, "sheet", s => {
    s.data.columns.push({ id: SHEET_LINK_COLUMNS.document, name: "関連Document", type: "url" })
    s.data.rows[0].cells[SHEET_LINK_COLUMNS.document] = "https://app.example/documents/5"
    const original = s.api
    s.api = async (...args) => {
      const result = await original(...args)
      if (result.documents) result.documents.push({ id: "5", title: "過去の記事", document_kind: "post" })
      return result
    }
  })
  await f.flush()
  assert.equal(!!f.container.querySelector('a[href="/documents/5"]'), enabled)
  assert.doesNotMatch(f.container.textContent, /無効な関連付け/)
  await f.click("関連付け")
  const select = document.querySelector('select[aria-label="関連ドキュメント"]')
  assert.equal(select.value, "5")
  assert.equal(select.textContent.includes("過去の記事"), enabled)
  assert.equal(select.querySelector('option[value="5"]').disabled, !enabled)
  assert.match(select.textContent, /台本/)
  assert.equal(f.s.calls.some(c => c.options.method === "PATCH"), false)
})

test('row links select same Project owned candidates, save URL columns, and open targets',async t=>{
 const f=await fixture(t);await f.click('関連付け');
 assert.doesNotMatch(document.body.textContent,/他人のTask/);
 await f.input(document.querySelector('select[aria-label="関連ドキュメント"]'),'2');await f.input(document.querySelector('select[aria-label="関連タスク"]'),'3');await f.click('関連付けを保存する');await f.settle();
 assert.equal(f.s.data.rows[0].cells[SHEET_LINK_COLUMNS.document],'https://app.example/documents/2');assert.equal(f.s.data.rows[0].cells[SHEET_LINK_COLUMNS.task],'https://app.example/tasks/3');
 assert.ok(f.container.querySelector('a[href="/documents/2"]'));assert.ok(f.container.querySelector('a[href="/tasks/3"]'));
 assert.ok(f.s.calls.filter(c=>c.options.method==='PATCH').every(c=>c.owner==='owner-a'))
})
test('deleted references render as invalid without a clickable stale link',async t=>{
 const f=await fixture(t,'sheet',s=>{s.data.columns.push({id:SHEET_LINK_COLUMNS.document,name:'関連Document',type:'url'});s.data.rows[0].cells[SHEET_LINK_COLUMNS.document]='https://app.example/documents/999'});await f.flush();
 assert.match(f.container.textContent,/無効な関連付け/);assert.equal(Boolean(f.container.querySelector('a[href*="999"]')),false);
 await f.click('関連付け');await f.input(document.querySelector('select[aria-label="関連ドキュメント"]'),'');await f.click('関連付けを保存する');await f.settle();assert.equal(f.s.data.rows[0].cells[SHEET_LINK_COLUMNS.document],null)
})


test('server 422 after a deleted reference can recover by unlinking without losing another cell edit',async t=>{
 const f=await fixture(t,'sheet',s=>{
  s.data.columns.push({id:SHEET_LINK_COLUMNS.document,name:'関連Document',type:'url'});s.data.rows[0].cells[SHEET_LINK_COLUMNS.document]='https://app.example/documents/999';
  const api=s.api;s.api=async(p,o,i={})=>{if(i.method==='PATCH'&&JSON.parse(i.body).document.sheet.rows[0].cells[SHEET_LINK_COLUMNS.document]){s.calls.push({path:p,owner:o,options:i});throw new ApiException(422,{code:'validation_failed',message:'関連付けを解除してください'})}return api(p,o,i)};
 });
 const cleared=f.s.clears.length;await f.input(f.container.querySelector('select[aria-label="ステータス：投稿案"]'),'進行中');await f.settle();assert.match(f.container.textContent,/保存できていません/);assert.equal(f.s.clears.length,cleared);
 await f.click('関連付け');await f.input(document.querySelector('select[aria-label="関連ドキュメント"]'),'');await f.click('関連付けを保存する');await f.settle();
 const writes=f.s.calls.filter(c=>c.options.method==='PATCH').map(c=>JSON.parse(c.options.body).document);
 assert.equal(writes.length,2);assert.equal(writes[1].sheet.rows[0].cells[SHEET_LINK_COLUMNS.document],null);assert.notEqual(writes[1].client_operation_id,writes[0].client_operation_id);
 assert.equal(f.s.data.rows[0].cells[f.s.data.columns.find(c=>c.role==='status').id],'進行中');assert.match(f.container.textContent,/自動保存済み/);
})
test('a sheet without its deleted Project can clear existing references and keep other edits',async t=>{
 const f=await fixture(t,'sheet',s=>{s.doc.project=null;s.data.columns.push({id:SHEET_LINK_COLUMNS.document,name:'関連Document',type:'url'});s.data.rows[0].cells[SHEET_LINK_COLUMNS.document]='https://app.example/documents/2';const api=s.api;s.api=(p,o,i={})=>{if(i.method==='PATCH'&&JSON.parse(i.body).document.sheet.rows[0].cells[SHEET_LINK_COLUMNS.document])throw new ApiException(422,{code:'validation_failed',message:'関連付けにはProjectが必要です'});return api(p,o,i)}});
 await f.input(f.container.querySelector('select[aria-label="ステータス：投稿案"]'),'進行中');await f.settle();
 await f.click('関連付けを解除');await f.click('この行の関連付けを解除する');await f.settle();
 assert.equal(f.s.data.rows[0].cells[SHEET_LINK_COLUMNS.document],null);assert.match(f.container.textContent,/自動保存済み/);assert.equal(Boolean(f.container.querySelector('a[href="/documents/2"]')),false);
})
test('a reference from another frontend origin resolves through the owned Project index to a local path',async t=>{
 const f=await fixture(t,'sheet',s=>{s.data.columns.push({id:SHEET_LINK_COLUMNS.document,name:'関連Document',type:'url'});s.data.rows[0].cells[SHEET_LINK_COLUMNS.document]='https://another-frontend.example/documents/2'});await f.flush();
 assert.ok(f.container.querySelector('a[href="/documents/2"]'));assert.doesNotMatch(f.container.textContent,/無効な関連付け/);assert.equal(Boolean(f.container.querySelector('a[href^="https://another-frontend"]')),false);
 await f.click('関連付け');assert.equal(document.querySelector('select[aria-label="関連ドキュメント"]').value,'2');
})
test('CSV warns that content from a failed save remains unsaved in ReNote',async t=>{
 const copied=[];Object.defineProperty(win.navigator,'clipboard',{configurable:true,value:{writeText:async text=>copied.push(text)}});
 const f=await fixture(t,'sheet',s=>{s.fail=true});await f.input(f.container.querySelector('select[aria-label="ステータス：投稿案"]'),'進行中');await f.settle();await f.click('CSVをコピー');
 assert.ok(copied[0].includes('進行中'));assert.match(f.container.textContent,/ReNoteへの保存は完了していません/);
})


test('unlinking reports invalid neighboring cells without closing the dialog or throwing',async t=>{
 const f=await fixture(t,'sheet',s=>{s.doc.project=null;s.data.columns.push({id:SHEET_LINK_COLUMNS.document,name:'関連Document',type:'url'});s.data.rows[0].cells[SHEET_LINK_COLUMNS.document]='https://app.example/documents/2'});
 const url=f.container.querySelector('input[aria-label="投稿URL：投稿案"]');await f.input(url,'javascript:bad');await act(async()=>url.dispatchEvent(new win.FocusEvent('focusout',{bubbles:true})));
 await f.click('関連付けを解除');await f.click('この行の関連付けを解除する');assert.match(document.body.textContent,/他のセルの入力を確認してください/);assert.ok(document.querySelector('[role="dialog"]'));
})

test('text cells autosave their latest contents without leaving the input',async t=>{
 const f=await fixture(t);const memo=f.container.querySelector('input[aria-label="メモ：投稿案"]');await f.input(memo,'編集中の内容');assert.equal(f.s.backup.dirty,true);assert.equal(f.s.backup.value.data.rows[0].cells[f.s.data.columns[4].id],'編集中の内容');await f.settle();assert.equal(f.s.data.rows[0].cells[f.s.data.columns[4].id],'編集中の内容');assert.equal(f.s.calls.filter(c=>c.options.method==='PATCH').length,1);assert.equal(memo.value,'編集中の内容')
})
test('populated template and custom columns can change type and survive reopening',async t=>{
 const f=await fixture(t,'sheet',s=>{s.data.rows[0].cells[s.data.columns[4].id]='12'});await f.click('列を編集');const fields=[...document.querySelectorAll('fieldset')];assert.equal(fields[0].querySelector('select').disabled,true);assert.equal(fields[1].querySelector('select').disabled,false);assert.equal(fields[4].querySelector('select').disabled,false);await f.input(fields[4].querySelector('select'),'number');await f.click('列を保存');await f.settle();assert.equal(f.s.data.columns[4].type,'number');assert.equal(f.s.data.rows[0].cells[f.s.data.columns[4].id],12);await f.click('列を編集');assert.equal([...document.querySelectorAll('fieldset')][4].querySelector('select').value,'number')
})
test('used status choice names can be edited with their cell values',async t=>{
 const f=await fixture(t);await f.click('列を編集');const status=[...document.querySelectorAll('fieldset')][1];const option=status.querySelector('input[aria-label="選択肢1"]');assert.ok(option);await f.input(option,'準備中');await f.click('列を保存');await f.settle();assert.equal(f.s.data.rows[0].cells[f.s.data.columns[1].id],'準備中');assert.equal(f.s.data.columns[1].role,undefined)
})

test('incompatible column edits keep the dialog and all stored cells intact',async t=>{
 const f=await fixture(t,'sheet',s=>{s.data.rows[0].cells[s.data.columns[4].id]='文章'});await f.click('列を編集');const field=[...document.querySelectorAll('fieldset')][4];await f.input(field.querySelector('select'),'number');await f.click('列を保存');assert.match(document.querySelector('[role="alert"]').textContent,/メモ.*1行目/);assert.ok(document.querySelector('[role="dialog"][aria-label="列を編集"]'));assert.equal(f.s.data.columns[4].type,'text');assert.equal(f.s.data.rows[0].cells[f.s.data.columns[4].id],'文章');assert.equal(f.s.calls.some(c=>c.options.method==='PATCH'),false)
})
test('deleting an option still used by a row is blocked without clearing cells',async t=>{
 const f=await fixture(t);await f.click('列を編集');const status=[...document.querySelectorAll('fieldset')][1];await act(async()=>status.querySelector('button[aria-label="選択肢1を削除"]').click());assert.match(document.querySelector('[role="alert"]').textContent,/使用中の選択肢は削除できません/);assert.equal(status.querySelectorAll('input[aria-label^="選択肢"]').length,3);assert.equal(f.s.data.rows[0].cells[f.s.data.columns[1].id],'未着手');assert.equal(f.s.calls.some(c=>c.options.method==='PATCH'),false)
})
test('focused numeric input retains its buffer during ACK and normalizes on blur',async t=>{
 const f=await fixture(t,'sheet',s=>{s.data.columns[4].type='number';s.data.rows[0].cells[s.data.columns[4].id]=7});const input=f.container.querySelector('input[aria-label="メモ：投稿案"]');await act(async()=>input.focus());await f.input(input,'007');await f.settle();assert.equal(input.value,'007');assert.equal(f.s.data.rows[0].cells[f.s.data.columns[4].id],7);await act(async()=>input.blur());assert.equal(input.value,'7');await act(async()=>f.container.querySelector('button[aria-label="最新の内容を再取得"]').click());await f.flush();assert.equal(f.container.querySelector('input[aria-label="メモ：投稿案"]').value,'7')
})

test('an incomplete native date does not clear the stored date, while an intentional clear saves',async t=>{
 const prior='2026-11-29T12:00:00.000Z';const f=await fixture(t,'sheet',s=>{s.data.rows[0].cells[s.data.columns[2].id]=prior});const date=f.container.querySelector('input[aria-label="期日：投稿案"]');Object.defineProperty(date,'validity',{configurable:true,value:{badInput:true}});await f.input(date,'');await f.settle();assert.equal(f.s.calls.some(c=>c.options.method==='PATCH'),false);assert.equal(f.s.data.rows[0].cells[f.s.data.columns[2].id],prior);await act(async()=>date.dispatchEvent(new win.FocusEvent('focusout',{bubbles:true})));Object.defineProperty(date,'validity',{configurable:true,value:{badInput:false}});await f.input(date,'');await f.settle();assert.equal(f.s.data.rows[0].cells[f.s.data.columns[2].id],null)
})

test('a populated text column can become choices whose inferred labels are editable',async t=>{
 const f=await fixture(t,'sheet',s=>{s.data.rows[0].cells[s.data.columns[4].id]='以前の名前'});await f.click('列を編集');const memo=[...document.querySelectorAll('fieldset')][4];await f.input(memo.querySelector('select'),'select');await f.input(memo.querySelector('input[aria-label="選択肢1"]'),'新しい名前');await f.click('列を保存');await f.settle();assert.equal(f.s.data.columns[4].type,'select');assert.deepEqual(f.s.data.columns[4].options,['新しい名前']);assert.equal(f.s.data.rows[0].cells[f.s.data.columns[4].id],'新しい名前')
})


test('role removal requires confirmation and cancelling keeps the column draft and original data',async t=>{
 const f=await fixture(t,'sheet',s=>{s.confirm=false;s.data.columns[1].name='PRIVATE_STATUS_NAME'});await f.click('列を編集');const status=[...document.querySelectorAll('fieldset')][1];await f.input(status.querySelector('input[aria-label="選択肢1"]'),'準備中');await f.click('列を保存');assert.equal(f.s.confirmations.length,1);assert.match(f.s.confirmations[0].description,/件数サマリ.*取り消し線.*未着手.*戻せません/);assert.doesNotMatch(f.s.confirmations[0].description,/PRIVATE_STATUS_NAME/);assert.ok(document.querySelector('[role="dialog"][aria-label="列を編集"]'));assert.equal(status.querySelector('input[aria-label="選択肢1"]').value,'準備中');assert.equal(f.s.data.columns[1].role,'status');assert.equal(f.s.calls.some(c=>c.options.method==='PATCH'),false);f.s.confirm=true;await f.click('列を保存');await f.settle();assert.equal(f.s.data.columns[1].role,undefined);assert.equal(f.s.data.rows[0].cells[f.s.data.columns[1].id],'準備中')
})
test('a pending role confirmation prevents duplicate apply and closing until the decision',async t=>{
 const pending=deferred();const f=await fixture(t,'sheet',s=>{s.confirm=pending.promise});await f.click('列を編集');await f.input([...document.querySelectorAll('fieldset')][2].querySelector('select'),'text');await f.click('列を保存');await f.click('保存中…');assert.equal(f.s.confirmations.length,1);assert.match(f.s.confirmations[0].description,/期日.*強調/);assert.equal([...document.querySelectorAll('fieldset')][2].disabled,true);await act(async()=>document.querySelector('button[aria-label="閉じる"]').click());assert.ok(document.querySelector('[role="dialog"][aria-label="列を編集"]'));assert.equal(f.s.calls.some(c=>c.options.method==='PATCH'),false);await act(async()=>pending.resolve(true));await f.settle();assert.equal(f.s.data.columns[2].type,'text');assert.equal(f.s.calls.filter(c=>c.options.method==='PATCH').length,1)
})
test('ordinary column changes do not ask to remove a role',async t=>{
 const f=await fixture(t,'sheet',s=>{s.confirm=false;s.data.rows[0].cells[s.data.columns[4].id]='12'});await f.click('列を編集');await f.input([...document.querySelectorAll('fieldset')][4].querySelector('select'),'number');await f.click('列を保存');await f.settle();assert.equal(f.s.confirmations.length,0);assert.equal(f.s.data.rows[0].cells[f.s.data.columns[4].id],12)
})
test('a role confirmation cannot apply after the owner changes',async t=>{
 const pending=deferred();const f=await fixture(t,'sheet',s=>{s.confirm=pending.promise});await f.click('列を編集');await f.input([...document.querySelectorAll('fieldset')][2].querySelector('select'),'text');await f.click('列を保存');f.s.owner='owner-b';f.s.doc={...f.s.doc,title:'別ownerのスプシ'};await act(async()=>{for(const cb of f.s.listeners)cb('SIGNED_IN',{user:{id:'owner-b'}})});await f.flush();await act(async()=>pending.resolve(true));await f.settle();assert.match(f.container.textContent,/別ownerのスプシ/);assert.equal(f.s.calls.some(c=>c.options.method==='PATCH'),false);assert.equal(f.s.data.columns[2].role,'due')
})
for(const [label,invalid,valid] of [['投稿URL：投稿案','h','https://example.com'],['メモ：投稿案','-','12'],['投稿タイトル：投稿案','','変更した投稿']])test(`validation waits until blur for ${label}, then valid focused input autosaves`,async t=>{
 const f=await fixture(t,'sheet',s=>{if(label.startsWith('メモ')){s.data.columns[4].type='number';s.data.rows[0].cells[s.data.columns[4].id]=7}});const input=f.container.querySelector(`input[aria-label="${label}"]`);await act(async()=>input.focus());await f.input(input,invalid);await f.settle();assert.equal(f.container.querySelector('[role="alert"]'),null);assert.doesNotMatch(f.container.textContent,/保存できていません/);assert.match(f.container.textContent,/未保存の変更があります/);assert.equal(f.s.calls.some(c=>c.options.method==='PATCH'),false);await act(async()=>input.blur());assert.ok(f.container.querySelector('[role="alert"]'));await act(async()=>input.focus());assert.equal(f.container.querySelector('[role="alert"]'),null);await f.input(input,valid);await f.settle();assert.equal(f.s.calls.filter(c=>c.options.method==='PATCH').length,1);assert.equal(f.container.querySelector('[role="alert"]'),null);assert.equal(document.activeElement,input)
})
test('save failures remain visible while a valid cell is focused',async t=>{
 const f=await fixture(t,'sheet',s=>{s.fail=true});const input=f.container.querySelector('input[aria-label="メモ：投稿案"]');await act(async()=>input.focus());await f.input(input,'保存したい内容');await f.settle();assert.equal(document.activeElement,input);assert.match(f.container.querySelector('[role="alert"]').textContent,/接続を確認/);assert.equal(input.value,'保存したい内容')
})


test('live editing and column conversion retain managed row links with their URL type locked',async t=>{
 const f=await fixture(t,'sheet',s=>{s.data.columns.push({id:SHEET_LINK_COLUMNS.document,name:'関連Document',type:'url'});s.data.rows[0].cells[SHEET_LINK_COLUMNS.document]='https://app.example/documents/2';s.data.rows[0].cells[s.data.columns[4].id]='12'});
 const memo=f.container.querySelector('input[aria-label="メモ：投稿案"]');await act(async()=>memo.focus());await f.input(memo,'34');await f.settle();assert.equal(f.s.data.rows[0].cells[f.s.data.columns[4].id],'34');assert.equal(f.s.backup.value.data.rows[0].cells[f.s.data.columns[4].id],'34');await act(async()=>memo.blur());
 await f.click('列を編集');const fields=[...document.querySelectorAll('fieldset')];assert.equal(fields[5].querySelector('select').disabled,true);assert.equal(fields[4].querySelector('select').disabled,false);
 await f.input(fields[4].querySelector('select'),'number');await f.click('列を保存');await f.settle();assert.equal(f.s.data.rows[0].cells[f.s.data.columns[4].id],34);assert.equal(f.s.data.rows[0].cells[SHEET_LINK_COLUMNS.document],'https://app.example/documents/2');assert.ok(f.container.querySelector('a[href="/documents/2"]'));
})


for(const mode of ['sheet','embedded'])test(`sheet Bot request uses the whole Document and waits for persistence (${mode})`,async t=>{
 const f=await fixture(t,mode);await f.flush();assert.equal(f.s.botProps.documentId,'1');assert.equal(f.s.botProps.revision,0);assert.equal(f.s.botProps.blockedReason,null);
 f.s.fail=true;await f.input(f.container.querySelector('select[aria-label="ステータス：投稿案"]'),'進行中');assert.ok(f.s.botProps.blockedReason);await f.settle();assert.match(f.s.botProps.blockedReason,/保存/);
 f.s.fail=false;await f.click('もう一度試す');assert.equal(f.s.botProps.revision,1);assert.equal(f.s.botProps.blockedReason,null)
})


test('new import previews Google TSV without writing until the separate create action',async t=>{
 const f=await fixture(t,'new');await f.click('CSV・スプシから取り込む');await f.input(document.querySelector('textarea'),'項目名\t内容\n企画A\t調べる');
 assert.match(document.body.textContent,/取り込みプレビュー/);assert.equal(f.s.calls.some(c=>c.options.method==='POST'||c.options.method==='PATCH'),false)
 await f.click('この内容を使う');assert.match(f.container.textContent,/取込済み：2列・1行/);assert.equal(f.s.calls.some(c=>c.options.method==='POST'),false)
 await f.input(f.container.querySelector('input[placeholder="例：インスタ運用管理"]'),'取り込んだ表');await f.click('スプシを作成する');
 const posts=f.s.calls.filter(c=>c.options.method==='POST');assert.equal(posts.length,1);const data=JSON.parse(posts[0].options.body).document.sheet;assert.deepEqual(data.columns.map(c=>c.name),['項目名','内容']);assert.equal(data.rows[0].cells[data.columns[1].id],'調べる')
})
test('append preview maps names and saves only after confirmation using the existing revision',async t=>{
 const f=await fixture(t);await f.click('取り込む');await f.input(document.querySelector('textarea'),'投稿タイトル,ステータス\n追加,未着手');
 assert.equal(f.s.calls.some(c=>c.options.method==='PATCH'),false);await f.click('追記して保存する');await f.settle();
 const writes=f.s.calls.filter(c=>c.options.method==='PATCH');assert.equal(writes.length,1);const body=JSON.parse(writes[0].options.body).document;assert.equal(body.sheet_revision,0);assert.equal(body.sheet.rows.length,2);assert.deepEqual(body.sheet.columns,f.s.data.columns);assert.match(f.container.textContent,/自動保存済み/)
})
test('replacement cancel leaves current sheet untouched; explicit confirmation replaces it',async t=>{
 const f=await fixture(t);await f.click('取り込む');await f.input(document.querySelector('[role="dialog"] select'),'replace');await f.input(document.querySelector('textarea'),'項目,内容\n置き換えた行,本文');await f.click('置き換えを確認する');
 assert.match(document.body.textContent,/5列・1行 → 2列・1行/);assert.match(document.body.textContent,/今の内容をCSVで書き出す/);await f.click('キャンセル');assert.equal(f.s.calls.some(c=>c.options.method==='PATCH'),false);assert.equal(f.s.data.columns.length,5)
 await f.click('取り込む');await f.input(document.querySelector('[role="dialog"] select'),'replace');await f.input(document.querySelector('textarea'),'項目,内容\n置き換えた行,本文');await f.click('置き換えを確認する');await f.click('置き換えて保存する');await f.settle();assert.equal(f.s.data.columns.length,2);assert.equal(f.s.data.rows[0].cells[f.s.data.columns[0].id],'置き換えた行')
})
test('append type mismatch and unmatched columns block confirmation until mapping is explicitly skipped',async t=>{
 const f=await fixture(t);await f.click('取り込む');await f.input(document.querySelector('textarea'),'投稿タイトル,ステータス,不明\n追加,未知,本文');
 const button=()=>[...document.querySelectorAll('button')].find(b=>b.textContent==='追記して保存する');assert.equal(button().disabled,true)
 await f.input(document.querySelector('select[aria-label="3列目の対応先"]'),'skip');assert.equal(button().disabled,true);assert.match(document.body.textContent,/登録された選択肢/)
 await f.input(document.querySelector('select[aria-label="2列目の対応先"]'),'skip');assert.equal(button().disabled,false);await f.click('追記して保存する');await f.settle();assert.equal(f.s.data.rows.length,2);assert.equal(f.s.data.rows[1].cells[f.s.data.columns[1].id],null)
})
test('409 after import retains all incoming rows and does not claim successful saving',async t=>{
 const f=await fixture(t,'sheet',s=>{const api=s.api;s.api=async(p,o,i={})=>{if(i.method==='PATCH'){s.calls.push({path:p,owner:o,options:i});throw new ApiException(409,{code:'sheet_revision_conflict',message:'別の画面で更新されました。手元の内容を残してください。'})}return api(p,o,i)}})
 await f.click('取り込む');await f.input(document.querySelector('textarea'),'投稿タイトル\n競合でも保持');await f.click('追記して保存する');await f.settle();assert.equal(f.container.querySelectorAll('tbody tr').length,2);assert.match(f.container.textContent,/保存できていません/);assert.equal(f.s.backup.value.data.rows.length,2);assert.equal(f.s.calls.filter(c=>c.options.method==='PATCH').length,1)
})
test('offline disables import, CSV, TSV and share before any ownership requests',async t=>{
 const f=await fixture(t,'sheet',s=>{s.offline=true});for(const name of ['取り込む','共有','TSVをコピー','CSVをコピー','CSVをダウンロード'])assert.equal([...f.container.querySelectorAll('button')].find(b=>b.textContent===name).disabled,true,name);assert.match(f.container.textContent,/編集・取り込み・書き出しはオンラインに戻ってから/)
})
test('new-sheet offline import and creation entries are disabled',async t=>{
 const f=await fixture(t,'new',s=>{s.offline=true});assert.equal([...f.container.querySelectorAll('button')].find(b=>b.textContent==='CSV・スプシから取り込む').disabled,true)
})
test('owner change while previewing prevents applying a private import',async t=>{
 const f=await fixture(t);await f.click('取り込む');await f.input(document.querySelector('textarea'),'投稿タイトル\n前のアカウントの入力');f.s.owner='owner-b';await act(async()=>{for(const cb of f.s.listeners)cb('SIGNED_IN',{user:{id:'owner-b'}})});await f.flush();assert.equal(f.s.calls.some(c=>c.options.method==='PATCH'),false);assert.doesNotMatch(document.body.textContent,/前のアカウントの入力/)
})
test('an unannounced owner mismatch at final confirmation never applies or saves the import',async t=>{
 const f=await fixture(t);await f.click('取り込む');await f.input(document.querySelector('textarea'),'投稿タイトル\n秘密の入力');f.s.owner='other';await f.click('追記して保存する');await f.settle();assert.equal(f.s.calls.some(c=>c.options.method==='PATCH'),false);assert.match(document.body.textContent,/ログイン状態を確認できません/)
})
test('TSV copy reuses server ownership verification and preserves quotes/tabs',async t=>{
 const copied=[];Object.defineProperty(win.navigator,'clipboard',{configurable:true,value:{writeText:async text=>copied.push(text)}})
 const f=await fixture(t,'sheet',s=>{s.data.rows[0].cells[s.data.columns[0].id]='改行\nと\t"引用"'});await f.click('TSVをコピー');assert.match(copied[0],/\t/);assert.match(copied[0],/"改行\nと\t""引用"""/);assert.match(f.container.textContent,/TSVをコピーしました/)
 f.s.owner='other';await f.click('TSVをコピー');assert.equal(copied.length,1)
})
test('file sharing prepares authorized BOM CSV, then shares synchronously from the final click',async t=>{
 const shares=[];let inClick=false
 Object.defineProperty(win.navigator,'canShare',{configurable:true,value:({files})=>files.length===1});Object.defineProperty(win.navigator,'share',{configurable:true,value:payload=>{assert.equal(inClick,true);shares.push(payload);return Promise.resolve()}})
 const f=await fixture(t);await f.click('共有');assert.equal(shares.length,0);const button=[...document.querySelectorAll('button')].find(b=>b.textContent==='共有する');assert.ok(button)
 await act(async()=>{inClick=true;button.click();inClick=false});await f.flush();assert.equal(shares.length,1);const file=shares[0].files[0];assert.equal(file.name,'renote-sheet.csv');assert.deepEqual([...new Uint8Array(await file.arrayBuffer()).slice(0,3)],[239,187,191]);assert.match(await file.text(),/投稿案/)
})
test('file sharing unsupported browsers get a download action and no native share',async t=>{
 Object.defineProperty(win.navigator,'canShare',{configurable:true,value:()=>false});const f=await fixture(t);await f.click('共有');assert.match(document.body.textContent,/この端末ではファイル共有を使えません/);assert.equal([...document.querySelectorAll('button')].some(b=>b.textContent==='共有する'),false);assert.ok([...document.querySelectorAll('button')].find(b=>b.textContent==='CSVをダウンロード'))
})
test('file sharing authorization failure exposes no downloadable private file',async t=>{
 const f=await fixture(t);const api=f.s.api;f.s.api=(p,o,i)=>p.includes('include=sheet')?Promise.reject(Error('denied')):api(p,o,i);await f.click('共有');assert.match(document.body.textContent,/CSVを書き出せませんでした/);const dialog=document.querySelector('[role="dialog"]');assert.equal([...dialog.querySelectorAll('button')].some(b=>b.textContent==='CSVをダウンロード'),false)
})
test('file sharing prepared data is discarded on logout even with an explicit owner prop',async t=>{
 Object.defineProperty(win.navigator,'canShare',{configurable:true,value:()=>true});const f=await fixture(t,'owned');await f.click('共有');f.s.owner=null;await act(async()=>{for(const cb of f.s.listeners)cb('SIGNED_OUT',null)});await f.flush();assert.equal([...document.querySelectorAll('button')].some(b=>b.textContent==='共有する'),false)
})

async function selectImportFile(f,file){const input=document.querySelector('[role="dialog"] input[type="file"]');assert.ok(input);Object.defineProperty(input,'files',{configurable:true,value:[file]});await act(async()=>input.dispatchEvent(new win.Event('change',{bubbles:true})));await f.flush()}
test('CSV file input reads BOM content and creates only through the explicit create action',async t=>{
 const f=await fixture(t,'new');await f.click('CSV・スプシから取り込む');await selectImportFile(f,new File(['\uFEFF項目,内容\r\nファイルの行,"改行\n本文"'],'google.csv',{type:'text/csv'}));assert.match(document.body.textContent,/UTF-8/);assert.equal(document.querySelector('textarea').value,'項目,内容\r\nファイルの行,"改行\n本文"');assert.equal(f.s.calls.some(c=>c.options.method==='POST'),false);await f.click('この内容を使う');assert.match(f.container.textContent,/取込済み：2列・1行/)
})
test('late file reads cannot overwrite a more recent paste',async t=>{
 const pending=deferred(),f=await fixture(t,'new');await f.click('CSV・スプシから取り込む');await selectImportFile(f,{name:'late.csv',size:20,arrayBuffer:()=>pending.promise});await f.input(document.querySelector('textarea'),'項目\n新しい貼り付け');await act(async()=>pending.resolve(new TextEncoder().encode('項目\n古いファイル').buffer));assert.equal(document.querySelector('textarea').value,'項目\n新しい貼り付け');await f.click('この内容を使う');assert.equal(f.s.backup.value.data.rows[0].cells[f.s.backup.value.data.columns[0].id],'新しい貼り付け')
})
test('file read after an account change cannot restore the prior owner input',async t=>{
 const pending=deferred(),f=await fixture(t,'owned');await f.click('取り込む');await selectImportFile(f,{name:'late.csv',size:20,arrayBuffer:()=>pending.promise});f.s.owner='other';await act(async()=>{for(const cb of f.s.listeners)cb('SIGNED_IN',{user:{id:'other'}})});await act(async()=>pending.resolve(new TextEncoder().encode('投稿タイトル\n前のアカウントの入力').buffer));assert.equal(document.querySelector('textarea').value,'');assert.equal([...document.querySelectorAll('button')].find(b=>b.textContent==='追記して保存する').disabled,true)
})
test('unsupported and oversized files fail without reading bytes or saving data',async t=>{
 const f=await fixture(t,'new');await f.click('CSV・スプシから取り込む');let reads=0;for(const file of [{name:'sheet.xlsx',size:1},{name:'sheet.csv',size:4*1024*1024+1}]){await selectImportFile(f,{...file,arrayBuffer:()=>{reads++;throw Error('must not read')}})}assert.equal(reads,0);assert.match(document.body.textContent,/4MiB/);assert.equal(f.s.calls.some(c=>c.options.method==='POST'),false)
})

test('import previews code and precision preservation, shows type guidance, and restores sparse statuses',async t=>{
 const f=await fixture(t,'new');await f.click('CSV・スプシから取り込む');await f.input(document.querySelector('textarea'),'項目,コード,高精度,ステータス\nA,1E3,0.12345678901234567890,未着手\nB,2E4,1.0000000000000001,完了')
 assert.match(document.body.textContent,/通常の数字は数値になります/);assert.match(document.body.textContent,/商品コードなどは.*文字列/)
 assert.equal(document.querySelector('select[aria-label="2列目の型"]').value,'text');assert.equal(document.querySelector('select[aria-label="3列目の型"]').value,'text');assert.equal(document.querySelector('select[aria-label="4列目の型"]').value,'select')
 assert.equal(f.s.calls.some(c=>c.options.method==='POST'),false);await f.click('この内容を使う');await f.input(f.container.querySelector('input[placeholder="例：インスタ運用管理"]'),'商品コード表');await f.click('スプシを作成する')
 const saved=JSON.parse(f.s.calls.find(c=>c.options.method==='POST').options.body).document.sheet;assert.equal(saved.rows[0].cells[saved.columns[1].id],'1E3');assert.equal(saved.rows[0].cells[saved.columns[2].id],'0.12345678901234567890');assert.equal(saved.columns[3].role,'status');assert.deepEqual(saved.columns[3].options,['未着手','進行中','完了'])
})
test('forcing a lossy numeric type blocks import until text is selected, without changing the source',async t=>{
 const f=await fixture(t,'new');await f.click('CSV・スプシから取り込む');const source='項目,高精度\nA,0.12345678901234567890';await f.input(document.querySelector('textarea'),source);await f.input(document.querySelector('select[aria-label="2列目の型"]'),'number')
 assert.match(document.body.textContent,/精度が失われます/);assert.equal([...document.querySelectorAll('button')].find(b=>b.textContent==='この内容を使う').disabled,true);assert.equal(document.querySelector('textarea').value,source);assert.equal(f.s.calls.some(c=>c.options.method==='POST'),false)
 await f.input(document.querySelector('select[aria-label="2列目の型"]'),'text');await f.click('この内容を使う');assert.equal(f.s.backup.value.data.rows[0].cells[f.s.backup.value.data.columns[1].id],'0.12345678901234567890')
})


test('document list exposes the import entry only for the enabled account',async t=>{
 const f=await fixture(t,'list');await f.flush();const entry=[...f.container.querySelectorAll('a')].find(a=>a.textContent==='CSV・スプシから取り込む');assert.ok(entry);assert.equal(entry.getAttribute('href'),'/documents/new?format=sheet&import=1')
 f.s.owner='owner-b';f.s.capability=false;await act(async()=>{for(const cb of f.s.listeners)cb('SIGNED_IN',{user:{id:'owner-b'}})});await f.flush();assert.equal([...f.container.querySelectorAll('a')].some(a=>a.textContent==='CSV・スプシから取り込む'),false)
})
test('document list keeps optional import hidden without sheet capability',async t=>{
 const f=await fixture(t,'list',s=>{s.capability=false});await f.flush();assert.equal([...f.container.querySelectorAll('a')].some(a=>a.textContent==='CSV・スプシから取り込む'),false)
})
test('import query opens the existing dialog only after sheet readiness',async t=>{
 const page=await NewDocumentPage({searchParams:Promise.resolve({format:'sheet',import:'1'})});assert.equal(page.type,NewSheetClient);assert.equal(page.props.initialImportOpen,true)
 const f=await fixture(t,'new',()=>{},{initialImportOpen:true});await f.flush();assert.ok(f.container.querySelector('[role="dialog"]'));assert.ok(f.container.querySelector('input[type="file"]'));assert.match(f.container.textContent,/BOM 付き UTF-8・Shift_JIS/);assert.match(f.container.textContent,/Excel/);assert.match(f.container.textContent,/\.xlsx は CSV/)
})
test('import query does not open a dialog for an unavailable account',async t=>{
 const f=await fixture(t,'new',s=>{s.capability=false},{initialImportOpen:true});await f.flush();assert.equal(f.container.querySelector('[role="dialog"]'),null)
})
