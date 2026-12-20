import assert from 'node:assert/strict'
import {test,after} from 'node:test'
import {createRequire} from 'node:module'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
const frontend=fileURLToPath(new URL('../../../',import.meta.url)),req=createRequire(join(frontend,'package.json'))
const {build,stop}=req('esbuild'),{Window}=req('happy-dom'),dir=mkdtempSync(join(tmpdir(),'renote-sheet-save-'))
after(()=>{stop();rmSync(dir,{recursive:true,force:true})})
await build({absWorkingDir:frontend,outfile:join(dir,'fixture.cjs'),platform:'node',format:'cjs',bundle:true,logLevel:'silent',stdin:{resolveDir:frontend,loader:'tsx',contents:`import React from 'react';export {act,createElement} from 'react';export {createRoot} from 'react-dom/client';import {useSheetEditor} from './src/components/sheets/use-sheet-editor';export{saveSheet}from'./src/lib/documents/sheets';export{ApiException}from'@/lib/api/client';import {createSheetTemplate} from '../shared/document-sheet.ts';const initial=createSheetTemplate('custom');export const titleColumn=initial.columns[0].id;initial.rows=[{id:crypto.randomUUID(),cells:{[titleColumn]:'original'}}];export function Fixture({owner='A'}){const editor=useSheetEditor(owner,'1',{data:initial,revision:0});globalThis.__sheetEditor=editor;return <p>{String(editor.data.rows[0].cells[titleColumn])}</p>}`},plugins:[{name:'mock',setup(b){b.onResolve({filter:/^(react|react-dom)(\/.*)?$/},a=>({path:req.resolve(a.path),external:true}));b.onResolve({filter:/^@\/lib\/api\/client$/},a=>({path:a.path,namespace:'mock'}));b.onLoad({filter:/.*/,namespace:'mock'},()=>({contents:`export class ApiException extends Error{constructor(status,error){super(error.message);this.status=status;this.error=error}};export async function apiFetchForOwner(path,owner,init){if(globalThis.__sheetTransport)return globalThis.__sheetTransport(path,owner,init);const b=JSON.parse(init.body).document;const sheet=await globalThis.__sheetSave(owner,path.split('/').at(-1),b.sheet,b.sheet_revision,b.client_operation_id);return{document:{id:path.split('/').at(-1),content_format:'sheet'},sheet}}`,loader:'js'}));}}]})
const win=new Window({url:'https://app.example/documents/1'});for(const n of ['window','document','navigator','Node','Element','HTMLElement'])Object.defineProperty(globalThis,n,{configurable:true,value:n==='window'?win:win[n]});globalThis.IS_REACT_ACT_ENVIRONMENT=true;after(()=>win.happyDOM.close())
const {act,createElement,createRoot,Fixture,titleColumn,saveSheet,ApiException}=createRequire(import.meta.url)(join(dir,'fixture.cjs'))
async function mount(){const el=document.createElement('div');document.body.append(el);const root=createRoot(el);await act(async()=>root.render(createElement(Fixture,{key:'A',owner:'A'})));return {edit:async text=>{await act(async()=>globalThis.__sheetEditor.edit(data=>({...data,rows:data.rows.map(row=>({...row,cells:{...row.cells,[titleColumn]:text}}))})))},close:async()=>{await act(async()=>root.unmount());el.remove()},switchOwner:async()=>{await act(async()=>root.render(createElement(Fixture,{key:'B',owner:'B'})))}}}
test('a late ACK never erases edits queued behind the flight',async()=>{
 const calls=[];let resolve;globalThis.__sheetSave=(...args)=>{calls.push(args);return calls.length===1?new Promise(r=>{resolve=r}):Promise.resolve({data:args[2],revision:args[3]+1})}
 const ui=await mount();try {
  await ui.edit('A');await act(async()=>{void globalThis.__sheetEditor.save()});
  await ui.edit('B');await act(async()=>resolve({data:calls[0][2],revision:1}));
  assert.equal(globalThis.__sheetEditor.data.rows[0].cells[titleColumn],'B');assert.equal(globalThis.__sheetEditor.dirty,true)
  await act(async()=>globalThis.__sheetEditor.save());assert.equal(calls.length,2);assert.equal(calls[1][3],1);assert.equal(calls[1][2].rows[0].cells[titleColumn],'B');assert.notEqual(calls[0][4],calls[1][4]);assert.equal(globalThis.__sheetEditor.dirty,false)
 }finally{await ui.close()}
})
test('a failed save retries the same snapshot and operation before newer edits',async()=>{
 const calls=[];globalThis.__sheetSave=(...args)=>{calls.push(args);return calls.length===1?Promise.reject(Error('offline')):Promise.resolve({data:args[2],revision:args[3]+1})}
 const ui=await mount();try {
  await ui.edit('A');await act(async()=>globalThis.__sheetEditor.save());assert.equal(globalThis.__sheetEditor.dirty,true);assert.equal(globalThis.__sheetEditor.error,'offline')
  await ui.edit('B');await act(async()=>globalThis.__sheetEditor.save());assert.deepEqual(calls[0],calls[1]);assert.equal(globalThis.__sheetEditor.data.rows[0].cells[titleColumn],'B')
  await act(async()=>globalThis.__sheetEditor.save());assert.equal(calls[2][3],1);assert.equal(calls[2][2].rows[0].cells[titleColumn],'B');assert.equal(globalThis.__sheetEditor.dirty,false)
 }finally{await ui.close()}
})
test('missing null cells normalize once, and late owner responses stay isolated',async()=>{
 const calls=[];let resolve;globalThis.__sheetSave=(...args)=>{calls.push(args);return new Promise(r=>{resolve=r})}
 const ui=await mount();try {
  await ui.edit('A');await act(async()=>{void globalThis.__sheetEditor.save()});await ui.switchOwner();await act(async()=>resolve({data:calls[0][2],revision:1}));assert.equal(globalThis.__sheetEditor.data.rows[0].cells[titleColumn],'original');assert.equal(globalThis.__sheetEditor.revision,0);assert.equal(globalThis.__sheetEditor.dirty,false)
 }finally{await ui.close()}
})

test('a committed save with a lost ACK accepts the server replay and drains the next edit',async()=>{
 const calls=[];let committed=null
 globalThis.__sheetTransport=async(path,owner,options)=>{
  const body=JSON.parse(options.body).document;calls.push({path,owner,body})
  if(!committed){committed={operation:body.client_operation_id,data:body.sheet,revision:body.sheet_revision+1};throw Error('ACK lost')}
  const replay=committed.operation===body.client_operation_id
  if(!replay)committed={operation:body.client_operation_id,data:body.sheet,revision:body.sheet_revision+1}
  return {document:{id:'1',content_format:'sheet'},sheet:{data:committed.data,revision:committed.revision},replayed:replay}
 }
 const ui=await mount();try {
  await ui.edit('A');await act(async()=>globalThis.__sheetEditor.save());assert.equal(globalThis.__sheetEditor.error,'ACK lost')
  await ui.edit('B');await act(async()=>globalThis.__sheetEditor.save());assert.deepEqual(calls[0],calls[1]);assert.equal(globalThis.__sheetEditor.revision,1);assert.equal(globalThis.__sheetEditor.error,null);assert.equal(globalThis.__sheetEditor.data.rows[0].cells[titleColumn],'B');assert.equal(globalThis.__sheetEditor.dirty,true)
  await act(async()=>globalThis.__sheetEditor.save());assert.equal(calls.length,3);assert.equal(calls[2].body.sheet_revision,1);assert.notEqual(calls[2].body.client_operation_id,calls[1].body.client_operation_id);assert.equal(committed.revision,2);assert.equal(globalThis.__sheetEditor.dirty,false)
 }finally{await ui.close();delete globalThis.__sheetTransport}
})
test('a replay flag alone cannot acknowledge an unchanged revision or different content',async()=>{
 const calls=[];globalThis.__sheetSave=(...args)=>{calls.push(args);return Promise.resolve({data:args[2],revision:1})}
 const ui=await mount();try {
  await ui.edit('A');await act(async()=>globalThis.__sheetEditor.save());const data=calls[0][2]
  globalThis.__sheetTransport=async()=>({document:{id:'1',content_format:'sheet'},sheet:{data,revision:0},replayed:true})
  await assert.rejects(saveSheet('A','1',data,0,crypto.randomUUID()),e=>e.status===409)
  const wrong=structuredClone(data);wrong.rows[0].cells[titleColumn]='not the sent content'
  globalThis.__sheetTransport=async()=>({document:{id:'1',content_format:'sheet'},sheet:{data:wrong,revision:1},replayed:true})
  await assert.rejects(saveSheet('A','1',data,0,crypto.randomUUID()),e=>e.status===409)
 }finally{await ui.close();delete globalThis.__sheetTransport}
})


test('a definitive validation rejection is retried from corrected current content with a new operation',async()=>{
 const calls=[];globalThis.__sheetTransport=async(path,owner,options)=>{
  const body=JSON.parse(options.body).document;calls.push(body);
  if(calls.length===1)throw new ApiException(422,{code:'validation_failed',message:'参照を解除してください'});
  return {document:{id:'1',content_format:'sheet'},sheet:{data:body.sheet,revision:1}};
 };
 const ui=await mount();try {
  await ui.edit('rejected');await act(async()=>globalThis.__sheetEditor.save());
  await ui.edit('corrected');await act(async()=>globalThis.__sheetEditor.save());
  assert.equal(calls.length,2);assert.equal(calls[1].sheet.rows[0].cells[titleColumn],'corrected');
  assert.equal(calls[1].sheet_revision,0);assert.notEqual(calls[1].client_operation_id,calls[0].client_operation_id);
  assert.equal(globalThis.__sheetEditor.dirty,false);
 }finally{await ui.close();delete globalThis.__sheetTransport}
})
