import assert from "node:assert/strict"
import { after, test } from "node:test"
import { createRequire } from "node:module"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const frontend = fileURLToPath(new URL("../../../", import.meta.url))
const requireFrontend = createRequire(join(frontend, "package.json"))
const { build, stop } = requireFrontend("esbuild")
const { Window } = requireFrontend("happy-dom")
const directory = mkdtempSync(join(tmpdir(), "renote-document-submit-"))
const outfile = join(directory, "fixture.cjs")
after(() => { stop(); rmSync(directory, { recursive: true, force: true }) })

const mocks = {
  "next/link": "import React from 'react'; export default function Link({children,...props}){return React.createElement('a',props,children)}",
  "next/navigation": "export function useRouter(){return {push(path){globalThis.__documentSubmit.pushed.push(path)}}}",
  "@/lib/api/documents": "export async function fetchDocument(){if(globalThis.__documentSubmit.fetchDocument)return globalThis.__documentSubmit.fetchDocument();return {id:'1',title:'保存済み',body:'本文',document_type:'draft',updated_at:'2026-11-29T01:00:00.123456Z'}};export async function updateDocument(id,input){globalThis.__documentSubmit.updated=input;if(globalThis.__documentSubmit.respondUpdate)return globalThis.__documentSubmit.respondUpdate();throw new (globalThis.__documentApiException)(409,{code:'document_conflict',message:'conflict'})};export async function createDocument(input){globalThis.__documentSubmit.created.push(input);if(globalThis.__documentSubmit.respond)return globalThis.__documentSubmit.respond();return {id:'created-document',project:null}}",
  "@/lib/api/projects": "export async function fetchProjects(){return []}",
  "@/lib/bot/passkey-totp": "export const prepareBotTotp=async()=>({mode:'verify',factorId:'sample'});export const verifyBotTotp=async()=>({dispose(){}})",
  "@/lib/api/client": "export const invalidateBrowserSessionCache=()=>{};export class ApiException extends Error{constructor(status,error){super(error.message);this.status=status;this.error=error}};export async function readFreshBrowserSessionUserId(){return globalThis.__documentSubmit.sessionOwner??'fixture-owner'};export async function apiFetchForOwner(){return {sheet_capabilities:{enabled:false}}}",
  "@/lib/supabase/client": "export const createSupabaseBrowserClient=()=>({auth:{onAuthStateChange(cb){if(!globalThis.__documentSubmit.listeners)Object.defineProperty(globalThis.__documentSubmit,'listeners',{value:new Set(),configurable:true});globalThis.__documentSubmit.listeners.add(cb);return{data:{subscription:{unsubscribe(){globalThis.__documentSubmit.listeners?.delete(cb)}}}}}}})",
  "@/hooks/useDocumentWikiLinks": "export function useDocumentWikiLinks(){return undefined}",
  "@/components/common/ConfirmDialogProvider": "export const useConfirmDialog=()=>async()=>false",
  "@/lib/pwa/online-status": "export function useIsOffline(){return false}",
}
await build({
  absWorkingDir: frontend, outfile, platform: "node", format: "cjs", bundle: true, logLevel: "silent",
  stdin: {
    contents: "export {act,createElement} from 'react';export {createRoot} from 'react-dom/client';export {NewDocumentClient} from './src/components/documents/NewDocumentClient.tsx';export {EditDocumentClient} from './src/components/documents/EditDocumentClient.tsx';export{ApiException}from'@/lib/api/client';export{readUnsavedDraftRecord}from'./src/components/documents/DocumentEditToolbar.tsx';",
    resolveDir: frontend, loader: "tsx",
  },
  plugins: [{ name: "document-submit-boundaries", setup(build) {
    build.onResolve({ filter: /^(?:react|react-dom)(?:\/.*)?$/ }, args => ({ path: requireFrontend.resolve(args.path), external: true }))
    build.onResolve({ filter: /.*/ }, args => Object.hasOwn(mocks, args.path) ? { path: args.path, namespace: "mock" } : undefined)
    build.onLoad({ filter: /.*/, namespace: "mock" }, args => ({ contents: mocks[args.path], loader: "js", resolveDir: frontend }))
  } }],
})

const win = new Window({ url: "https://app.example/documents/new" })
for (const name of [
  "document", "navigator", "HTMLElement", "HTMLInputElement", "HTMLButtonElement",
  "HTMLTextAreaElement", "Element", "Node", "Event", "KeyboardEvent", "MouseEvent",
  "history", "location", "sessionStorage", "localStorage",
]) Object.defineProperty(globalThis, name, { configurable: true, value: win[name] })
Object.defineProperty(globalThis, "window", { configurable: true, value: win })
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const { act, createElement, createRoot, NewDocumentClient, EditDocumentClient, ApiException, readUnsavedDraftRecord } = createRequire(import.meta.url)(outfile)
globalThis.__documentApiException = ApiException
after(() => win.happyDOM.close())

async function fixture(t, props = {}, setup = () => {}) {
  const state = { created: [], pushed: [] }
  globalThis.__documentSubmit = state
  sessionStorage.clear()
  localStorage.clear()
  setup(state)
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => {
    await act(() => root.unmount())
    container.remove()
  })
  await act(async () => root.render(createElement(NewDocumentClient, props)))
  const title = container.querySelector('input[placeholder="無題"]')
  const url = container.querySelector('input[type="url"]')
  const body = container.querySelector("textarea")
  const form = container.querySelector("form")
  assert.ok(title && url && body && form)
  async function fill(element, value) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value").set.call(element, value)
      element.dispatchEvent(new win.Event("input", { bubbles: true }))
    })
  }
  await fill(title, "明示的に作成するDocument")
  return { container, title, url, body, form, fill, state }
}

async function keydown(target, init = {}) {
  const event = new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init })
  await act(async () => target.dispatchEvent(event))
  return event
}

// Happy DOM does not synthesize an input's native implicit submit from keydown.
// Complete that default action only for the ordinary Enter cases in these tests.
async function implicitEnter(input, form, init = {}) {
  const event = await keydown(input, init)
  if (!event.defaultPrevented) await act(async () => form.requestSubmit())
  return event
}

test("title Enter cannot create or navigate, even with a valid title", async t => {
  const f = await fixture(t)
  const event = await implicitEnter(f.title, f.form)
  assert.equal(event.defaultPrevented, true)
  assert.deepEqual(f.state, { created: [], pushed: [] })
  assert.equal(f.title.value, "明示的に作成するDocument")
})

test("slide URL Enter cannot create or navigate, even with valid form fields", async t => {
  const f = await fixture(t)
  await f.fill(f.url, "https://slides.example/document.pdf")
  const event = await implicitEnter(f.url, f.form)
  assert.equal(event.defaultPrevented, true)
  assert.deepEqual(f.state, { created: [], pushed: [] })
})

test("modified Enter in either single-line input also cannot submit", async t => {
  const f = await fixture(t)
  for (const target of [f.title, f.url]) for (const modifier of ["shiftKey", "ctrlKey", "metaKey", "altKey"]) {
    const event = await implicitEnter(target, f.form, { [modifier]: true })
    assert.equal(event.defaultPrevented, true, modifier)
  }
  assert.deepEqual(f.state, { created: [], pushed: [] })
})

test("IME composition and Safari keyCode 229 remain uncanceled for both inputs", async t => {
  const f = await fixture(t)
  for (const target of [f.title, f.url]) for (const init of [
    { isComposing: true }, { keyCode: 229 }, { isComposing: true, keyCode: 229 },
  ]) {
    const event = await keydown(target, init)
    assert.equal(event.defaultPrevented, false, JSON.stringify(init))
  }
  assert.deepEqual(f.state, { created: [], pushed: [] })
})

test("body Enter, select Enter and non-Enter input keys remain uncanceled", async t => {
  const f = await fixture(t)
  await f.fill(f.body, "本文の一行目\n二行目")
  assert.equal((await keydown(f.body)).defaultPrevented, false)
  assert.equal((await keydown(f.container.querySelector("select"))).defaultPrevented, false)
  assert.equal((await keydown(f.title, { key: "Tab" })).defaultPrevented, false)
  assert.equal(f.body.value, "本文の一行目\n二行目")
  assert.deepEqual(f.state, { created: [], pushed: [] })
})

test("新規作成の送信ボタンは「作成する」に統一し、PC幅とスマホ幅で1つずつ出す", async t => {
  const f = await fixture(t)
  const [top, bar, ...rest] = f.container.querySelectorAll('button[type="submit"]')
  assert.deepEqual([top, bar].map(item => item.textContent.trim()), ["作成する", "作成する"])
  assert.equal(rest.length, 0)
  assert.ok(top.classList.contains("max-md:hidden"))
  assert.ok(bar.closest(".fixed").classList.contains("md:hidden"))
})

test("新規作成に見出しのひな形を選ぶ欄を出さない", async t => {
  const f = await fixture(t)
  assert.doesNotMatch(f.container.textContent, /空の見出しから始める|見出しだけの間は選び直せます/)
  assert.equal(f.body.value, "")
})

for (const [index, place] of ["PC幅の上部", "スマホ幅の下部"].entries()) for (const key of ["click", "Enter", " "]) {
  test(place + "の作成する explicit " + key + " creates once and preserves the body", async t => {
    const f = await fixture(t)
    await f.fill(f.body, "保存する本文")
    const button = [...f.container.querySelectorAll("button")].filter(item => item.textContent.trim() === "作成する")[index]
    assert.ok(button)
    assert.equal(button.type, "submit")
    if (key !== "click") {
      const event = await keydown(button, { key })
      assert.equal(event.defaultPrevented, false)
    }
    // Model browser button activation after an uncanceled keyboard event.
    await act(async () => button.click())
    assert.equal(f.state.created.length, 1)
    assert.equal(f.state.created[0].title, "明示的に作成するDocument")
    assert.equal(f.state.created[0].excerpt, "保存する本文")
    assert.deepEqual(f.state.pushed, ["/documents/created-document"])
  })
}

test("explicit create with an empty title still validates without an API call", async t => {
  const f = await fixture(t)
  await f.fill(f.title, "  ")
  await act(async () => f.form.requestSubmit())
  assert.match(f.container.textContent, /タイトルを入力してください/)
  assert.deepEqual(f.state, { created: [], pushed: [] })
})

test("Projectから作成すると所属を固定し、既存レスポンスにprojectがなくてもドキュメントタブへ戻る", async t => {
  const f = await fixture(t, { initialProjectId: "12", returnToProject: true })
  const projectSelect = f.container.querySelector('select[aria-label="プロジェクト"]')
  assert.equal(projectSelect.disabled, true)
  assert.equal(f.container.querySelector('a[href="/projects/12?view=documents"]').textContent.trim(), "プロジェクトのドキュメント")
  await act(async () => f.form.requestSubmit())
  assert.equal(f.state.created[0].project_id, "12")
  assert.deepEqual(f.state.pushed, ["/projects/12?view=documents&document=created-document"])
})

test("Project文脈なしの作成は既存のDocument詳細への遷移を維持する", async t => {
  const f = await fixture(t, { initialProjectId: "12" })
  await act(async () => f.form.requestSubmit())
  assert.deepEqual(f.state.pushed, ["/documents/created-document?project_id=12"])
})

test("Project用draftは他のProjectやグローバルdraftを取り込まない", async t => {
  const f = await fixture(t, { initialProjectId: "12", returnToProject: true }, () => {
    for (const key of ["renote:doc-draft:new", "renote:doc-draft:new:project:99"])
      sessionStorage.setItem(key, JSON.stringify({ ownerId: "fixture-owner", value: { title: "他のProject", excerpt: "混ざってはいけない", projectId: "99" } }))
  })
  assert.equal(f.body.value, "")
  await act(async () => f.form.requestSubmit())
  assert.equal(f.state.created[0].project_id, "12")
  assert.doesNotMatch(f.state.created[0].excerpt, /混ざってはいけない/)
})

test("保存中の二重送信を防ぎ、失敗時は入力を残して明示的に再試行できる", async t => {
  let reject
  const f = await fixture(t, { initialProjectId: "12", returnToProject: true }, s => {
    s.respond = () => new Promise((_, no) => { reject = no })
  })
  await f.fill(f.body, "保存前の本文")
  await act(async () => { f.form.requestSubmit(); f.form.requestSubmit() })
  assert.equal(f.state.created.length, 1)
  await act(async () => reject(Error("private failure")))
  assert.equal(f.body.value, "保存前の本文")
  assert.match(f.container.textContent, /作成できませんでした/)
  assert.deepEqual(f.state.pushed, [])
  f.state.respond = undefined
  await act(async () => f.form.requestSubmit())
  assert.equal(f.state.created.length, 2)
  assert.deepEqual(f.state.pushed, ["/projects/12?view=documents&document=created-document"])
})

for (const status of [401, 403, 503, 0, 600, "type", "untrusted"]) {
  test(`m3: 作成失敗${status}は安全な種別とHTTP statusだけをログに出す`, async t => {
    const marker = "PRIVATE_DOCUMENT_BODY_AND_TOKEN"
    const error = typeof status === "number"
      ? new ApiException(status, { code: marker, message: marker, details: { token: marker } })
      : status === "type" ? new TypeError(marker) : { status: 503, message: marker, token: marker }
    const f = await fixture(t, { initialProjectId: "12", returnToProject: true }, s => { s.respond = async () => { throw error } })
    const logs = [], original = console.error
    console.error = (...args) => logs.push(args)
    try { await act(async () => f.form.requestSubmit()) } finally { console.error = original }
    const validStatus = typeof status === "number" && status >= 100 && status <= 599 ? status : null
    assert.deepEqual(logs, [["[documents] failed to create document", {
      http_status: validStatus,
      error_type: typeof status === "number" ? "api" : status === "type" ? "type" : "unknown",
    }]])
    assert.doesNotMatch(JSON.stringify(logs), new RegExp(marker))
    assert.deepEqual(f.state.pushed, [])
    assert.equal(f.title.value, "明示的に作成するDocument")
  })
}


test("new form offers restore/discard without silently applying the durable draft", async t => {
  const f = await fixture(t, {}, () => localStorage.setItem("renote:doc-draft:new", JSON.stringify({version:1,ownerId:"fixture-owner",savedAt:Date.now(),value:{title:"復元する題名",excerpt:"書きかけ"}})))
  assert.ok(f.container.textContent.includes("保存されていない書きかけ"))
  assert.notEqual(f.title.value, "復元する題名")
  const restore = [...f.container.querySelectorAll("button")].find(b => b.textContent === "復元する")
  await act(async () => restore.click())
  assert.equal(f.title.value, "復元する題名")
  assert.equal(f.body.value, "書きかけ")
})
test("edit sends precise expected version, retains input and backup on HTTP 409", async t => {
  sessionStorage.clear(); localStorage.clear()
  globalThis.__documentSubmit = {pushed:[],created:[]}
  const container=document.createElement("div");document.body.append(container)
  const root=createRoot(container)
  t.after(async()=>{await act(()=>root.unmount());container.remove()})
  await act(async()=>root.render(createElement(EditDocumentClient,{documentId:"1"})))
  const title=container.querySelector('input[placeholder="無題"]')
  await act(async()=>{Object.getOwnPropertyDescriptor(Object.getPrototypeOf(title),"value").set.call(title,"手元の変更");title.dispatchEvent(new win.Event("input",{bubbles:true}))})
  await act(async()=>container.querySelector("form").requestSubmit())
  assert.equal(globalThis.__documentSubmit.updated.expected_updated_at,"2026-11-29T01:00:00.123456Z")
  assert.equal(title.value,"手元の変更")
  assert.ok(container.textContent.includes("別の端末で更新"))
  assert.ok([...container.querySelectorAll("button")].some(b=>b.textContent==="最新をこの画面で確認"))
  assert.equal(Boolean(container.querySelector('a[target="_blank"]')),false)
  assert.equal(JSON.parse(localStorage.getItem("renote:doc-draft:1")).value.title,"手元の変更")
  assert.deepEqual(globalThis.__documentSubmit.pushed,[])
})

test("sign-out removes private editor state and pagehide cannot recreate its draft", async t=>{
 const f=await fixture(t);await f.fill(f.body,"非公開の書きかけ");assert.ok(localStorage.getItem("renote:doc-draft:new"));
 await act(async()=>{for(const cb of f.state.listeners)cb("SIGNED_OUT",null)});
 localStorage.removeItem("renote:doc-draft:new");
 await act(async()=>win.dispatchEvent(new win.Event("pagehide")));
 assert.equal(localStorage.getItem("renote:doc-draft:new"),null);
 assert.doesNotMatch(f.container.textContent,/非公開の書きかけ/);
})


test("draft restoration is also bound to the mounted editor owner", async()=>{
 localStorage.clear();sessionStorage.clear();globalThis.__documentSubmit={sessionOwner:"account-b"};
 localStorage.setItem("renote:doc-draft:new",JSON.stringify({version:1,ownerId:"account-b",savedAt:Date.now(),value:{title:"B private"}}));
 assert.equal(await readUnsavedDraftRecord("renote:doc-draft:new","account-a"),null);
 assert.equal((await readUnsavedDraftRecord("renote:doc-draft:new","account-b")).value.title,"B private");
})
test("recovery warns on a newer server version and preserves the original microsecond version",async t=>{
 sessionStorage.clear();localStorage.clear();globalThis.__documentSubmit={pushed:[],created:[]};
 localStorage.setItem("renote:doc-draft:1",JSON.stringify({version:1,ownerId:"fixture-owner",savedAt:Date.now(),value:{title:"古い版の編集",excerpt:"手元の本文",baseUpdatedAt:"2026-11-29T01:00:00.123455Z"}}));
 const container=document.createElement("div");document.body.append(container);const root=createRoot(container);
 t.after(async()=>{await act(()=>root.unmount());container.remove()});
 await act(async()=>root.render(createElement(EditDocumentClient,{documentId:"1"})));
 assert.ok(container.textContent.includes("元の版から更新されています"));assert.equal(container.querySelector('input[placeholder="無題"]').value,"保存済み");
 await act(async()=>[...container.querySelectorAll("button")].find(b=>b.textContent==="復元する").click());
 assert.equal(container.querySelector("textarea").value,"手元の本文");await act(async()=>container.querySelector("form").requestSubmit());
 assert.equal(globalThis.__documentSubmit.updated,undefined);
 assert.equal(JSON.parse(localStorage.getItem("renote:doc-draft:1")).value.baseUpdatedAt,"2026-11-29T01:00:00.123455Z");
 assert.ok([...container.querySelectorAll("button")].some(b=>b.textContent==="最新をこの画面で確認"));
})


test("Document conflict can be reviewed and saved inside the same editor without losing input",async t=>{
 sessionStorage.clear();localStorage.clear();const state={pushed:[],created:[]};globalThis.__documentSubmit=state;
 const container=document.createElement("div");document.body.append(container);const root=createRoot(container);
 t.after(async()=>{await act(()=>root.unmount());container.remove()});await act(async()=>root.render(createElement(EditDocumentClient,{documentId:"1"})));
 const title=container.querySelector('input[placeholder="無題"]');await act(async()=>{Object.getOwnPropertyDescriptor(Object.getPrototypeOf(title),"value").set.call(title,"手元の題名");title.dispatchEvent(new win.Event("input",{bubbles:true}))});
 await act(async()=>container.querySelector("form").requestSubmit());
 state.fetchDocument=async()=>({id:"1",title:"他の端末の題名",body:"他の端末の本文",document_type:"review",project:{id:"41",name:"最新Project"},slide_url:"https://example.com/slide",ship_on:"2026-12-01",updated_at:"2026-11-29T01:00:01.000001Z"});
 await act(async()=>[...container.querySelectorAll("button")].find(b=>b.textContent==="最新をこの画面で確認").click());
 assert.equal(title.value,"手元の題名");assert.equal(container.querySelector('textarea[aria-label="最新の本文"]').value,"他の端末の本文");
 assert.ok(container.textContent.includes("最新Project"));assert.ok(container.textContent.includes("2026-12-01"));
 assert.equal(JSON.parse(localStorage.getItem("renote:doc-draft:1")).value.baseUpdatedAt,"2026-11-29T01:00:00.123456Z");
 const body=container.querySelector('textarea:not([readonly])');await act(async()=>{Object.getOwnPropertyDescriptor(Object.getPrototypeOf(body),"value").set.call(body,"手元と最新を統合した本文");body.dispatchEvent(new win.Event("input",{bubbles:true}))});
 await act(async()=>[...container.querySelectorAll("button")].find(b=>b.textContent==="この版を確認して編集を続ける").click());
 assert.equal(title.value,"手元の題名");assert.equal(JSON.parse(localStorage.getItem("renote:doc-draft:1")).value.baseUpdatedAt,"2026-11-29T01:00:01.000001Z");
 state.respondUpdate=async()=>({id:"1"});await act(async()=>container.querySelector("form").requestSubmit());
 assert.equal(state.updated.expected_updated_at,"2026-11-29T01:00:01.000001Z");assert.equal(state.updated.title,"手元の題名");assert.equal(state.updated.excerpt,"手元と最新を統合した本文");assert.deepEqual(state.pushed,["/documents/1"]);assert.equal(localStorage.getItem("renote:doc-draft:1"),null);
})
test("failed latest-version reads preserve the draft and cannot unlock an unsafe save",async t=>{
 sessionStorage.clear();localStorage.clear();const state={pushed:[],created:[]};globalThis.__documentSubmit=state;
 const container=document.createElement("div");document.body.append(container);const root=createRoot(container);
 t.after(async()=>{await act(()=>root.unmount());container.remove()});await act(async()=>root.render(createElement(EditDocumentClient,{documentId:"1"})));
 await act(async()=>container.querySelector("form").requestSubmit());state.fetchDocument=async()=>{throw Error("unavailable")};
 await act(async()=>[...container.querySelectorAll("button")].find(b=>b.textContent==="最新をこの画面で確認").click());
 assert.ok(container.textContent.includes("最新の内容を取得できませんでした"));assert.equal(Boolean([...container.querySelectorAll("button")].find(b=>b.textContent==="この版を確認して編集を続ける")),false);
 assert.equal(container.querySelector('button[type="submit"]').disabled,true);assert.equal(container.querySelector('input[placeholder="無題"]').value,"保存済み");
})


test("the reviewed version still conflicts if another update arrives before saving",async t=>{
 sessionStorage.clear();localStorage.clear();const state={pushed:[],created:[]};globalThis.__documentSubmit=state;
 const container=document.createElement("div");document.body.append(container);const root=createRoot(container);
 t.after(async()=>{await act(()=>root.unmount());container.remove()});await act(async()=>root.render(createElement(EditDocumentClient,{documentId:"1"})));
 await act(async()=>container.querySelector("form").requestSubmit());
 state.fetchDocument=async()=>({id:"1",title:"更新済み",body:"最新",document_type:"draft",updated_at:"2026-11-29T02:00:00.123456Z"});
 await act(async()=>[...container.querySelectorAll("button")].find(b=>b.textContent==="最新をこの画面で確認").click());
 await act(async()=>[...container.querySelectorAll("button")].find(b=>b.textContent==="この版を確認して編集を続ける").click());
 await act(async()=>container.querySelector("form").requestSubmit());
 assert.equal(state.updated.expected_updated_at,"2026-11-29T02:00:00.123456Z");assert.ok(container.textContent.includes("別の端末で更新"));assert.equal(container.querySelector('button[type="submit"]').disabled,true);
 assert.ok(localStorage.getItem("renote:doc-draft:1"));assert.equal(container.querySelector('input[placeholder="無題"]').value,"保存済み");assert.deepEqual(state.pushed,[]);
})

test("protected editor clears old backups and never persists subsequent changes", async t => {
  sessionStorage.clear()
  localStorage.clear()
  localStorage.setItem("renote:doc-draft:1", "stale")
  globalThis.__documentSubmit = {pushed:[],created:[],fetchDocument:async()=>({
    id:"1",title:"資料",body:"架空の本文",document_type:"draft",protection_enabled:true,locked:false,
    updated_at:"2026-11-29T01:00:00.123456Z",
  })}
  const container=document.createElement("div")
  document.body.append(container)
  const root=createRoot(container)
  t.after(async()=>{await act(()=>root.unmount());container.remove()})
  await act(async()=>root.render(createElement(EditDocumentClient,{documentId:"1"})))
  const title=container.querySelector('input[placeholder="無題"]')
  await act(async()=>{
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(title),"value").set.call(title,"編集したタイトル")
    title.dispatchEvent(new win.Event("input",{bubbles:true}))
  })
  assert.equal(title.value,"編集したタイトル")
  assert.equal(localStorage.getItem("renote:doc-draft:1"), null)
})
