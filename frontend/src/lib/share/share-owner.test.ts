import assert from "node:assert/strict"
import { after, test } from "node:test"
import { createRequire } from "node:module"
import { mkdtempSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { fileURLToPath } from "node:url"
const frontend=fileURLToPath(new URL("../../../",import.meta.url)),req=createRequire(join(frontend,"package.json")),{build,stop}=req("esbuild"),dir=mkdtempSync(join(tmpdir(),"renote-share-owner-"))
const mocks={
 "@/lib/api/client":`export class ApiException extends Error{constructor(status,error){super(error.message);this.status=status;this.error=error}};export const readFreshBrowserSessionUserId=async()=>globalThis.__shareOwner.current;export const readPersistedBrowserSessionUserId=async()=>globalThis.__shareOwner.current;export const apiFetch=()=>{throw Error('unpinned')};export const apiFetchForOwner=async(path,owner)=>{globalThis.__shareOwner.sent.push({path,owner});return{task:{id:'1'},memo:{id:'2'}}};`,
 "@/lib/pwa/outbox-sync":`export const createWithOfflineQueue=async(item,send,deps)=>{const s=globalThis.__shareOwner;const read=s.offline?deps?.readOfflineUserId:deps?.readUserId;const owner=await(read?read():Promise.resolve(s.current));if(s.offline){s.queued.push({item,owner});return {task:{id:'1'},memo:{id:'2'}}}return send('fixture-key',owner)};`,
}
await build({absWorkingDir:frontend,outfile:join(dir,"owner.cjs"),platform:"node",format:"cjs",bundle:true,logLevel:"silent",stdin:{resolveDir:frontend,contents:`export{createMemo}from'./src/lib/api/memos';export{createTask}from'./src/lib/api/tasks';`},plugins:[{name:"owner",setup(b){b.onResolve({filter:/.*/},a=>Object.hasOwn(mocks,a.path)?{path:a.path,namespace:"mock"}:undefined);b.onLoad({filter:/.*/,namespace:"mock"},a=>({contents:mocks[a.path],loader:"js"}))}}]})
const {createMemo,createTask}=req(join(dir,"owner.cjs"))
after(()=>{stop();rmSync(dir,{recursive:true,force:true})})
for(const offline of [false,true])for(const kind of ["memo","task"])test(`${kind}: pinned owner is checked before ${offline?'queuing':'sending'}`,async()=>{
 const s={current:"owner-a",offline,sent:[],queued:[]};globalThis.__shareOwner=s
 const save=()=>kind==="memo"?createMemo({memo_text:"fixture",mode:"quick"},"owner-a"):createTask({title:"fixture",source_memo_text:"body",delegation_type:"other",time_budget_minutes:30},"owner-a")
 await save();assert.equal((offline?s.queued:s.sent)[0].owner,"owner-a")
 s.current="owner-b"
 await assert.rejects(save(),error=>error.error?.code==="session_mismatch")
 assert.equal(s.sent.length+s.queued.length,1)
})
