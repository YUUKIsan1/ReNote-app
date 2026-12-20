import assert from "node:assert/strict"
import { after, test, type TestContext } from "node:test"
import { createRequire } from "node:module"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { DOCUMENT_BODY_TEMPLATES } from "../documents/body-templates.ts"
const frontend = fileURLToPath(new URL("../../../", import.meta.url)), req = createRequire(join(frontend, "package.json"))
const { build, stop } = req("esbuild"), { Window } = req("happy-dom"), dir = mkdtempSync(join(tmpdir(), "renote-style-ui-"))
await build({absWorkingDir:frontend,outfile:join(dir,"fixture.cjs"),bundle:true,platform:"node",format:"cjs",logLevel:"silent",
 stdin:{contents:`export{act,createElement}from'react';export{renderToStaticMarkup}from'react-dom/server';export{BotStyleReadDisclosure}from'./src/components/bot/BotStyleReadDisclosure';export{createRoot}from'react-dom/client';export{ApiException}from'@/lib/api/client';export{BotStyleSettings,SetStyleNoteAction}from'./src/components/bot/BotStyleSettings';`,resolveDir:frontend,loader:"tsx"},
 plugins:[{name:"style-boundaries",setup(b){
  b.onResolve({filter:/^(?:react|react-dom)(?:\/.*)?$/},a=>({path:req.resolve(a.path),external:true}))
  b.onResolve({filter:/^(next\/link|@\/lib\/api\/(?:client|documents)|@\/lib\/launch-flags)$/},a=>({path:a.path,namespace:"fixture"}))
  b.onLoad({filter:/.*/,namespace:"fixture"},a=>({loader:"js",resolveDir:frontend,contents:a.path==="next/link"?`import React from'react';export default function Link({children,prefetch,...p}){return React.createElement('a',p,children)}`:
   a.path.endsWith("/client")?`export class ApiException extends Error{constructor(status,error){super(error.message);this.status=status;this.error=error}};export const apiFetchForOwner=(...args)=>globalThis.__styleFixture.api(...args)`:
   a.path.endsWith("/documents")?`export const fetchDocumentPage=(...args)=>globalThis.__styleFixture.docs(...args)`:
   `export const isBotStyleNoteEnabled=()=>globalThis.__styleFixture.enabled`}))
 }}]})
const win=new Window({url:"https://app.example/settings/bots"})
for(const name of ["window","document","navigator","Node","Element","HTMLElement","Event","MouseEvent"])
 Object.defineProperty(globalThis,name,{configurable:true,value:name==="window"?win:win[name]})
Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true})
const {act,createElement,createRoot,BotStyleSettings,SetStyleNoteAction,ApiException,renderToStaticMarkup,BotStyleReadDisclosure}=req(join(dir,"fixture.cjs"))
after(()=>{stop();win.happyDOM.close();rmSync(dir,{recursive:true,force:true})})
async function fixture(t:TestContext,opts:{enabled?:boolean;missing?:boolean}={}){
 const calls:{path:string;owner:string;init?:RequestInit}[]=[],docCalls:{filters:Record<string,unknown>;owner:string}[]=[],notices:string[]=[]
 const state={enabled:opts.enabled??true,owner:"owner-a",fail:false,missing:opts.missing??false,
  async api(path:string,owner:string,init?:RequestInit){assert.equal(state.owner,owner);calls.push({path,owner,init});
   if(state.missing){throw new ApiException(503,{code:"bot_style_unavailable",message:"fixture"})}
   if(state.fail)throw Error("offline")
   if(init?.method==="PUT"){const value=JSON.parse(String(init.body));return {style_document:value.style_document_id?{id:value.style_document_id,title:"ページ"}:null,metrics_sheet:value.metrics_sheet_id?{id:value.metrics_sheet_id,title:"数字"}:null}}
   return {style_document:null,metrics_sheet:null}
  },
  async docs(filters:Record<string,unknown>,owner:string){assert.equal(owner,state.owner);docCalls.push({filters,owner});return {documents:filters.cursor?[{id:"4",title:"次のページ",content_format:"page"}]:[{id:"2",title:"ページ",content_format:"page"},{id:"3",title:"数字",content_format:"sheet"}],next_cursor:filters.cursor?null:"next"}}
 }
 Object.assign(globalThis,{__styleFixture:state})
 const el=win.document.createElement("div");win.document.body.append(el);const root=createRoot(el)
 await act(async()=>root.render(createElement(BotStyleSettings,{owner:state.owner,key:state.owner})))
 t.after(async()=>{await act(async()=>root.unmount());el.remove()})
 const button=(text:string)=>{const b=[...el.querySelectorAll<HTMLButtonElement>("button")].find(b=>b.textContent===text);assert.ok(b,`Missing ${text}`);return b}
 const click=async(text:string)=>act(async()=>button(text).click())
 const choose=async(text:string)=>{const label=[...el.querySelectorAll("label")].find(l=>l.textContent===text);assert.ok(label);const input=label.querySelector<HTMLInputElement>("input");assert.ok(input);await act(async()=>input.click())}
 return {el,state,calls,docCalls,notices,button,click,choose,root}
}
test("style flag off makes no network call and renders no settings",async t=>{const f=await fixture(t,{enabled:false});assert.equal(f.el.textContent,"");assert.equal(f.calls.length,0);assert.equal(f.docCalls.length,0)})
test("owner settings pick page and sheet separately, paginate and save/clear without cookies",async t=>{
 const f=await fixture(t);await f.click("ページを選ぶ");let group=f.el.querySelector('fieldset[aria-label="スタイルノートの候補"]');assert.equal(group?.querySelectorAll("input").length,1);assert.ok(!group?.textContent?.includes("数字"));
 await f.click("次のドキュメントを表示");assert.ok(f.el.textContent?.includes("次のページ"));await f.choose("ページ");await f.click("シートを選ぶ");group=f.el.querySelector('fieldset[aria-label="数字の元（任意）の候補"]');assert.equal(group?.querySelectorAll("input").length,1);assert.ok(!group?.textContent?.includes("ページ"));await f.choose("数字");await f.click("読ませるものを保存");
 const put=f.calls.find(c=>c.init?.method==="PUT");assert.ok(put);assert.deepEqual(JSON.parse(String(put.init?.body)),{style_document_id:"2",metrics_sheet_id:"3"});assert.equal(put.init?.credentials,"omit");assert.ok(f.el.textContent?.includes("保存しました"));
 const clear=f.el.querySelector<HTMLButtonElement>('button[aria-label="スタイルノートの選択を解除"]');assert.ok(clear);await act(async()=>clear.click());await f.click("読ませるものを保存");assert.equal(JSON.parse(String(f.calls.at(-1)?.init?.body)).style_document_id,null)
})
test("save failure keeps selection and offers explicit retry; owner changes reset selection",async t=>{
 const f=await fixture(t);await f.click("ページを選ぶ");await f.choose("ページ");f.state.fail=true;await f.click("読ませるものを保存");assert.ok(f.el.textContent?.includes("保存を確認できませんでした"));assert.equal(f.el.querySelectorAll("input:checked").length,1)
 f.state.fail=false;await f.click("読ませるものを保存");assert.ok(f.el.textContent?.includes("保存しました"));f.state.owner="owner-b";await act(async()=>f.root.render(createElement(BotStyleSettings,{owner:"owner-b",key:"owner-b"})));assert.equal(f.el.querySelectorAll("input:checked").length,0);assert.equal(f.calls.at(-1)?.owner,"owner-b")
})
test("Document menu sends only its style selection and reports result outside the closing menu",async t=>{
 const f=await fixture(t);await act(async()=>f.root.render(createElement(SetStyleNoteAction,{owner:"owner-a",documentId:"7",className:"",onNotice:(v:string)=>f.notices.push(v)})));await f.click("Botのスタイルノートにする");assert.deepEqual(JSON.parse(String(f.calls.at(-1)?.init?.body)),{style_document_id:"7"});assert.equal(f.notices[0],"スタイルノートに設定しました。")
})
test("style template has only the eight requested empty headings",()=>{
 const template=DOCUMENT_BODY_TEMPLATES.find(t=>t.id==="style-note");assert.ok(template);assert.equal(template.name,"スタイルノート");assert.equal(template.body.split("\n").filter(Boolean).length,8);assert.ok(template.body.split("\n").filter(Boolean).every(line=>line.startsWith("## ")));assert.match(template.body,/## Botの学び（提案）/)
})

test("SQL missing shows preparation and retains a retry without selection controls",async t=>{const f=await fixture(t,{missing:true});assert.ok(f.el.textContent?.includes("準備中です"));assert.equal(f.el.querySelectorAll("fieldset").length,0);f.state.missing=false;await f.click("設定を再取得");assert.ok(f.el.textContent?.includes("ページを選ぶ"))})

test("style read disclosure explains cross-connection feedback only for enabled document read grants without requests",async t=>{
 const f=await fixture(t,{enabled:false});
 assert.equal(renderToStaticMarkup(createElement(BotStyleReadDisclosure,{scope:"documents:read"})),"");
 f.state.enabled=true;
 for(const scope of ["tasks:read","documents:append","bot_requests:read"])assert.equal(renderToStaticMarkup(createElement(BotStyleReadDisclosure,{scope})),"");
 const text=renderToStaticMarkup(createElement(BotStyleReadDisclosure,{scope:"documents:read"}));
 assert.match(text,/ほかのBot接続/);assert.match(text,/数字の新しい20行/);assert.match(text,/直近20件のOK／やり直しの一言/);assert.equal(f.calls.length,0);
})
