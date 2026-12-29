import { revisionDiff } from "./revision-diff.ts"
import assert from "node:assert/strict"
import { after, test } from "node:test"
import { setPostsEnabled } from "../../../test/posts-flag.ts"
import { createRequire } from "node:module"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const frontend = fileURLToPath(new URL("../../../", import.meta.url)), req = createRequire(join(frontend, "package.json"))
const { build, stop } = req("esbuild"), { Window } = req("happy-dom"), dir = mkdtempSync(join(tmpdir(), "renote-markdown-export-"))
const mocks = {
  "next/link": "import React from 'react';export default function Link({children,...p}){return React.createElement('a',p,children)}",
  "next/navigation": "export const useRouter=()=>({push(){},refresh(){}})",
  "@/lib/bot/passkey-totp": `
    export const prepareBotTotp = async () => globalThis.__mdExport.enroll
      ? {mode:'enroll', factorId:'sample', qrCode:globalThis.__mdExport.qrCode ?? 'data:image/svg+xml;utf-8,<svg></svg>', secret:'TEST-ONLY'}
      : {mode:'verify', factorId:'sample'}
    export const verifyBotTotp = async () => ({dispose(){}})
  `,
  "@/lib/api/client": "export const invalidateBrowserSessionCache=()=>{};export class ApiException extends Error{constructor(status,error){super(error.message);this.status=status;this.error=error}};export const apiFetch=(p,i)=>globalThis.__mdExport.api(p,undefined,i);export const apiFetchForOwner=(p,o,i)=>{if(o!==globalThis.__mdExport.owner)throw new ApiException(0,{code:'session_mismatch',message:'account changed'});return globalThis.__mdExport.api(p,o,i)};export const readFreshBrowserSessionUserId=async()=>globalThis.__mdExport.owner",
  "@/lib/supabase/client": "export const createSupabaseBrowserClient=()=>({auth:{onAuthStateChange(cb){globalThis.__mdExport.listeners.add(cb);return{data:{subscription:{unsubscribe(){globalThis.__mdExport.listeners.delete(cb)}}}}}}})",
  "@/components/sheets/DocumentSheetClient": "export const DocumentSheetClient=()=>null",
  "@/components/bot/BotRequestPanel": "import React from 'react';export function BotRequestPanel({section,onSectionChange}){return React.createElement('section',{'aria-label':'この項目のBot依頼'},React.createElement('button',{type:'button',onClick:()=>onSectionChange?.('request')},'依頼する'),React.createElement('button',{type:'button',onClick:()=>onSectionChange?.('history')},'履歴一覧'),React.createElement('p',null,section==='history'?'このDocumentの依頼履歴':'依頼フォーム'))}",
  "@/components/markdown/MarkdownContent": "import React from'react';export const MarkdownContent=({markdown})=>React.createElement('div',null,markdown)",
  "@/hooks/useDocumentWikiLinks": "export const useDocumentWikiLinks=()=>undefined",
  "@/lib/pwa/online-status": "export const useIsOffline=()=>Boolean(globalThis.__mdExport.offline)",
  "@/components/reading/ReadingMode": "export const ReadingToc=()=>null;export const useReadingChrome=()=>{}",
  "@/components/common/ConfirmDialogProvider": "export const useConfirmDialog=()=>async opts=>globalThis.__mdExport.confirm?.(opts)??false",
  "@/components/documents/DocumentRemainingTasksPanel": "export const DocumentRemainingTasksPanel=()=>null",
  "@/components/documents/SlidePreview": "import React from 'react';export const SlidePreview=()=>React.createElement('p',null,'スライド')",
  "@/lib/api/notion-integration": "export const fetchNotionConnection=()=>{throw Error('unexpected Notion connection')};export const pushNotionDocument=fetchNotionConnection",
  "@/lib/last-visited": "export const dropVisitedEntity=()=>{};export const recordEntityVisit=()=>{}",
  "@/lib/product-events": "export const trackProjectRevisited=()=>{}",
}
await build({absWorkingDir:frontend,outfile:join(dir,"fixture.cjs"),platform:"node",format:"cjs",bundle:true,logLevel:"silent",stdin:{resolveDir:frontend,loader:"tsx",contents:"export{ApiException}from'@/lib/api/client';export{act,createElement}from'react';export{createRoot}from'react-dom/client';export{ContentProtection}from'./src/components/security/ContentProtection';export{default as SecurityPage}from'./src/app/settings/security/page';export{DocumentDetailClient}from'./src/components/documents/DocumentDetailClient';export{fetchDocumentPage}from'@/lib/api/documents'"},plugins:[{name:"fixture",setup(b){
  b.onResolve({filter:/^(react|react-dom)(\/.*)?$/},a=>({path:req.resolve(a.path),external:true}))
  b.onResolve({filter:/.*/},a=>Object.hasOwn(mocks,a.path)?{path:a.path,namespace:"mock"}:undefined)
  b.onLoad({filter:/.*/,namespace:"mock"},a=>({contents:mocks[a.path],loader:"js"}))
}}]})
const win = new Window({url:"https://app.example/documents/1"})
for(const key of ["window","document","navigator","localStorage","Element","HTMLElement","Event","CustomEvent","Node"])Object.defineProperty(globalThis,key,{configurable:true,value:key==="window"?win:win[key]})
globalThis.IS_REACT_ACT_ENVIRONMENT=true
const {ApiException,act,createElement,createRoot,DocumentDetailClient,SecurityPage,ContentProtection,fetchDocumentPage}=req(join(dir,"fixture.cjs"))
after(()=>{stop();win.happyDOM.close();rmSync(dir,{recursive:true,force:true})})
function deferred(){let resolve;const promise=new Promise(r=>{resolve=r});return{promise,resolve}}
async function fixture(t,configure=()=>{}){
 win.history.replaceState({},"","/documents/1")
 const s={owner:"owner-a",listeners:new Set(),calls:[],blobs:[],downloads:[],copies:[],markdown:"# 日本語の資料\n\n保存済み本文",failure:null,gate:null}
 s.api=async(path,owner)=>{s.calls.push({path,owner});if(path.endsWith("/review_share"))return{share:null,comments:[],unresolved_count:0};if(path.endsWith("/markdown")){if(s.gate)await s.gate.promise;if(s.failure)throw s.failure;return{markdown:s.markdown,filename:"document-1.md"}}return{document:{id:"1",title:"日本語の資料",document_type:"draft",document_kind:s.kind ?? "knowledge",publication_status:s.status,slug:s.slug,post_format:"article",body:"保存済み本文",excerpt:"保存済み本文",generated_at:"2026-12-01T00:00:00Z",project:null,source_task:null,external_source:null,external_id:null,protection_enabled:s.protected??false,content_format:s.contentFormat??"page",slide_url:s.slideUrl??null}}}
 configure(s);globalThis.__mdExport=s
 const create=URL.createObjectURL,revoke=URL.revokeObjectURL,click=win.HTMLAnchorElement.prototype.click
 URL.createObjectURL=blob=>{s.blobs.push(blob);return "blob:fixture"};URL.revokeObjectURL=()=>{}
 win.HTMLAnchorElement.prototype.click=function(){s.downloads.push({filename:this.download,href:this.href})}
 Object.defineProperty(win.navigator,"clipboard",{configurable:true,value:{writeText:async text=>s.copies.push(text)}})
 const container=document.createElement("div");document.body.append(container);const root=createRoot(container)
 await act(async()=>root.render(createElement(DocumentDetailClient,{documentId:"1"})))
 const flush=()=>act(async()=>new Promise(r=>setTimeout(r,5)))
 const press=async label=>{const button=[...container.querySelectorAll("button")].find(b=>b.textContent.trim()===label);assert.ok(button,label);await act(async()=>button.click());await flush()}
 t.after(async()=>{await act(async()=>root.unmount());container.remove();URL.createObjectURL=create;URL.revokeObjectURL=revoke;win.HTMLAnchorElement.prototype.click=click})
 return{s,container,press,flush,root}
}
test("Markdown download refreshes the existing owner-authorized export and retains UTF-8",async t=>{
 const f=await fixture(t);await f.press("Markdownを表示");f.s.markdown="# 更新後の日本語\n\n- 資料\n\n```ts\nconst 件数 = 1\n```"
 await f.press("ダウンロード")
 assert.equal(f.s.calls.filter(c=>c.path.endsWith("/markdown")).length,2)
 assert.ok(f.s.calls.every(c=>c.owner==="owner-a"))
 assert.deepEqual(f.s.downloads,[{filename:"document-1.md",href:"blob:fixture"}])
 assert.equal(await f.s.blobs[0].text(),f.s.markdown)
 assert.match(f.s.blobs[0].type,/text\/markdown;charset=utf-8/)
})
test("cached Markdown cannot be copied or downloaded after server authorization fails",async t=>{
 const f=await fixture(t);await f.press("Markdownを表示");f.s.failure=Error("not found")
 await f.press("ダウンロード");assert.equal(f.s.blobs.length,0);assert.match(f.container.textContent,/取得できませんでした|書き出せませんでした/)
})
test("Markdown actions reject a changed owner even without an auth event",async t=>{
 const f=await fixture(t);await f.press("Markdownを表示");f.s.owner="owner-b"
 await f.press("コピー");assert.deepEqual(f.s.copies,[])
})
test("a late Markdown export after logout produces no download",async t=>{
 const f=await fixture(t);await f.press("Markdownを表示");const gate=deferred();f.s.gate=gate
 await f.press("ダウンロード");f.s.owner=null
 await act(async()=>{for(const cb of f.s.listeners)cb("SIGNED_OUT",null);gate.resolve()});await f.flush()
 assert.deepEqual(f.s.downloads,[]);assert.equal(f.s.blobs.length,0)
})
test("clipboard refusal preserves the authorized preview and offers a working download",async t=>{
 const f=await fixture(t);await f.press("Markdownを表示")
 Object.defineProperty(win.navigator,"clipboard",{configurable:true,value:{writeText:async()=>{throw Error("clipboard denied")}}})
 await f.press("コピー")
 assert.match(f.container.querySelector('[role="alert"]')?.textContent??"",/コピーできませんでした。ダウンロードをお試しください/)
 assert.ok(f.container.querySelector("pre")?.textContent.includes(f.s.markdown))
 assert.doesNotMatch(f.container.querySelector('[role="alert"]')?.textContent??"",/ログイン|開き直し/)
 await f.press("ダウンロード");assert.equal(f.s.downloads.length,1)
 assert.equal(f.s.calls.filter(c=>c.path.endsWith("/markdown")).length,3)
})
test("a clipboard failure after an unannounced owner change cannot preserve the previous preview",async t=>{
 const f=await fixture(t);await f.press("Markdownを表示")
 Object.defineProperty(win.navigator,"clipboard",{configurable:true,value:{writeText:async()=>{f.s.owner="owner-b";throw Error("clipboard denied")}}})
 await f.press("コピー")
 assert.equal(f.container.querySelector("pre"),null)
 assert.match(f.container.querySelector('[role="alert"]')?.textContent??"",/ログイン/)
 assert.deepEqual(f.s.downloads,[])
})
test("履歴一覧では本文・スライド・関連情報を隠し、依頼するに戻すと戻す",async t=>{
 const f=await fixture(t,s=>{s.slideUrl="https://slides.example/deck"})
 const body=f.container.querySelector('[aria-label="本文"]')
 const slide=[...f.container.querySelectorAll("p")].find(node=>node.textContent==="スライド")
 const related=[...f.container.querySelectorAll("button")].find(node=>node.textContent.trim()==="関連情報")
 const today=[...f.container.querySelectorAll("p")].find(node=>node.textContent==="今日出す")
 const title=f.container.querySelector("h1")
 const grid=title?.closest("article")?.parentElement
 assert.ok(body);assert.ok(slide);assert.ok(related);assert.ok(today);assert.ok(title);assert.ok(grid)
 assert.equal(body.closest("[hidden]"),null)
 assert.match(grid.className,/320px/)
 await f.press("履歴一覧")
 const history=[...f.container.querySelectorAll("p")].find(node=>node.textContent==="このDocumentの依頼履歴")
 assert.ok(history)
 assert.equal(body.isConnected,true)
 assert.equal(slide.isConnected,true)
 assert.ok(body.closest("[hidden]"))
 assert.ok(slide.closest("[hidden]"))
 assert.ok(related.closest("[hidden]"))
 assert.ok(today.closest("[hidden]"))
 assert.equal(history.closest("[hidden]"),null)
 assert.equal(title.closest("[hidden]"),null)
 assert.doesNotMatch(grid.className,/320px/)
 assert.match(f.container.querySelector('[aria-label="この項目のBot依頼"]')?.textContent??"",/依頼する/)
 await f.press("依頼する")
 assert.equal(body.closest("[hidden]"),null)
 assert.equal(slide.closest("[hidden]"),null)
 assert.equal(related.closest("[hidden]"),null)
 assert.equal(today.closest("[hidden]"),null)
 assert.match(grid.className,/320px/)
 assert.equal(body.isConnected,true)
})
test("document popup keeps the request height only while showing Bot history", async t => {
 const f = await fixture(t, withHistory)
 const popup = { editing: false, onClose() {}, renderEditor: () => null }
 await act(async () => f.root.render(createElement("section", { role: "dialog" },
   createElement(DocumentDetailClient, { documentId: "1", popup }))))
 const dialog = f.container.querySelector('[role="dialog"]')
 let height = 614
 Object.defineProperty(dialog, "offsetHeight", { get: () => height })
 await f.press("履歴一覧")
 assert.equal(dialog.style.height, "614px")
 await f.press("依頼する")
 assert.equal(dialog.style.height, "")
 height = 778
 await f.press("履歴一覧")
 assert.equal(dialog.style.height, "778px")
 await f.press("変更履歴")
 assert.equal(dialog.style.height, "")
 await f.press("ドキュメントに戻る")
 assert.equal(dialog.style.height, "778px")
})

test("the missing-owner screen links to login with the current Document context",async t=>{
 const path="/projects/41?view=documents&document=1"
 const f=await fixture(t,s=>{s.owner=null;win.history.replaceState({},"",path)})
 const link=f.container.querySelector('a[href^="/login"]');assert.ok(link)
 assert.equal(link.textContent,"ログインする")
 const url=new URL(link.getAttribute("href"),win.location.origin)
 assert.equal(url.pathname,"/login");assert.equal(url.origin,win.location.origin);assert.equal(url.searchParams.get("next"),path)
 assert.equal(f.s.calls.length,0)
})

test("投稿停止時も通常のドキュメントを編集・共有でき、投稿メニューと公開案内はない", async t => {
  setPostsEnabled(t, false)
  const { container } = await fixture(t)
  assert.ok(container.querySelector('a[href="/documents/1/edit"]'))
  assert.match(container.textContent, /変更履歴/)
  assert.match(container.textContent, /確認用リンクを共有/)
  assert.doesNotMatch(container.textContent, /投稿|仕上げて出す|公開の確認|承認して公開/)
  assert.equal(container.querySelector('a[href^="/posts"]'), null)
})

for (const enabled of [false, true]) {
  test(`ホームと資料検索は件数を絞る前に投稿を除外する (${enabled})`, async t => {
    setPostsEnabled(t, enabled)
    const { s } = await fixture(t)
    await fetchDocumentPage({ ship_on: "today", limit: 30 })
    const today = new URL(s.calls.at(-1).path, win.location.origin)
    assert.equal(today.searchParams.get("document_kind"), enabled ? null : "knowledge")
    assert.equal(today.searchParams.get("limit"), "30")
    await fetchDocumentPage({ document_kind: "post" })
    assert.match(s.calls.at(-1).path, /document_kind=post/)
  })

  for (const status of ["draft", "published"]) {
    test(`旧投稿の詳細からの導線と公開状態の表示 (${enabled}, ${status})`, async t => {
      setPostsEnabled(t, enabled)
      const { container } = await fixture(t, s => Object.assign(s, { kind: "post", status, slug: "sample" }))
      assert.equal(!!container.querySelector('a[href="/posts/manage"]'), enabled)
      assert.equal(!!container.querySelector('a[href="/posts/1/edit"]'), enabled)
      assert.equal(!!container.querySelector('a[href="/p/sample"]'), enabled && status === "published")
      assert.equal(container.textContent.includes("承認して公開"), enabled && status === "draft")
      assert.equal(container.querySelector('a[href="/documents/1/edit"]'), null)
      if (!enabled) {
        assert.ok(container.querySelector('a[href="/documents"]'))
        assert.doesNotMatch(container.textContent, /投稿|公開の確認|公開前プレビュー/)
        if (status === "published") assert.match(container.textContent, /公開中/)
      }
    })
  }
}

test("ドキュメントの「仕上げて出す」は投稿作成とは別に下書き管理へ移動する", async t => {
  setPostsEnabled(t, true)
  const { container } = await fixture(t)
  const menu = container.querySelector('details [role="group"]')
  const manage = menu?.querySelector('a[href="/posts/manage"]')
  assert.ok(manage)
  assert.match(manage.textContent, /仕上げて出す/)
  assert.ok([...menu.querySelectorAll("button")].some(button => button.textContent.trim() === "投稿を作成"))
})

test("locked details offer TOTP instead of body actions, then reload after verification", async t => {
  let locked = true
  const f = await fixture(t, s => {
    s.api = async () => ({ document: {
      id: "1", title: "星空の観察", document_type: "draft", generated_at: "2026-01-01", content_format: "page",
      protection_enabled: true, locked, body: locked ? "" : "架空の本文",
    } })
  })
  assert.match(f.container.textContent, /星空の観察/)
  assert.doesNotMatch(f.container.textContent, /架空の本文|編集|削除|Markdown|Notion|公開/)
  await f.press("認証アプリ（2FA）でロック解除")
  assert.equal(f.container.querySelector('img[alt="認証アプリ登録用QRコード"]'), null)
  const input = f.container.querySelector('input[autocomplete="one-time-code"]')
  assert.equal(document.activeElement, input)
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value").set.call(input,"123456")
    input.dispatchEvent(new win.Event("input",{bubbles:true}))
  })
  locked = false
  await act(async () => f.container.querySelector("form").requestSubmit())
  await f.flush()
  assert.match(f.container.textContent,/架空の本文/)
  assert.doesNotMatch(f.container.textContent,/投稿を作成|Notionに送信|依頼フォーム|変更履歴/)
})

test("security settings link to both kinds by title only", async t => {
  const f = await fixture(t)
  f.s.api = async path => {
    assert.equal(path, "/api/v1/content-protection")
    return { items: [{kind:"document",id:"1",title:"星空の観察"},{kind:"memo",id:"2",title:"持ち物"}] }
  }
  await act(async () => f.root.render(createElement(SecurityPage)))
  assert.match(f.container.querySelector('a[href="/documents/1"]').textContent,/星空の観察/)
  assert.match(f.container.querySelector('a[href="/memos/2"]').textContent,/持ち物/)
})

function checkEnrollment(container) {
  const qr = container.querySelector('img[alt="認証アプリ登録用QRコード"]')
  assert.ok(qr)
  assert.equal(document.activeElement, qr.closest("form").querySelector("h2"))
  // Supabase leaves the QR margin transparent. It must stay white on the dark card.
  assert.ok(qr.classList.contains("bg-white"), "white QR margin")
  assert.ok(qr.classList.contains("p-2"), "QR padding on all four sides")
  assert.ok(qr.classList.contains("forced-color-adjust-none"), "preserve the white QR background in forced colors")
  assert.ok(qr.classList.contains("max-w-full"), "fits narrow screens")
  assert.ok(Number(qr.getAttribute("width")) >= 256)
  assert.equal(qr.getAttribute("width"), qr.getAttribute("height"))
  assert.match(qr.getAttribute("src"), /^data:image\/svg\+xml/)
  const manual = qr.closest("form").querySelector("details")
  assert.equal(manual.hasAttribute("open"), false)
  assert.equal(manual.querySelector("code").textContent, "TEST-ONLY")
}

test("document protection keeps a light QR margin and clears enrollment on cancel", async t => {
  const f = await fixture(t, s => { s.enroll = true })
  await f.press("暗号化して保護")
  checkEnrollment(f.container)
  await f.press("キャンセル")
  assert.equal(f.container.querySelector('img[alt="認証アプリ登録用QRコード"]'), null)
  assert.doesNotMatch(f.container.textContent, /TEST-ONLY/)
})

test("a rejected QR source still offers manual setup without loading an external image", async t => {
  const f = await fixture(t, s => { s.enroll = true; s.qrCode = "https://example.invalid/qr.svg" })
  await f.press("暗号化して保護")
  const form = f.container.querySelector('section[aria-label="本文の保護"] form')
  assert.equal(form.querySelector("img"), null)
  assert.match(form.textContent, /QRコードを表示できません/)
  assert.equal(form.querySelector("details code").textContent, "TEST-ONLY")
})

test("memo protection offers enrollment and sends only the label after confirmation", async t => {
  const f = await fixture(t)
  f.s.enroll = true
  let saved, refreshed = false
  f.s.api = async (path, owner, init) => {
    assert.equal(path, "/api/v1/memos/3/protection")
    assert.equal(owner, f.s.owner)
    saved = JSON.parse(init.body)
  }
  await act(async () => f.root.render(createElement(ContentProtection, {
    kind: "memo", id: "3", owner: f.s.owner, refresh() { refreshed = true },
  })))
  await f.press("暗号化して保護")
  checkEnrollment(f.container)
  const [label, code] = f.container.querySelectorAll("input")
  const enter = (input, text) => act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input),"value").set.call(input,text)
    input.dispatchEvent(new win.Event("input",{bubbles:true}))
  })
  await enter(label, " ".repeat(3))
  await enter(code, "123456")
  await act(async () => f.container.querySelector("form").requestSubmit())
  assert.equal(saved, undefined)
  await enter(label, "星空メモ")
  await act(async () => f.container.querySelector("form").requestSubmit())
  await f.flush()
  assert.deepEqual(saved,{enabled:true, protection_label:"星空メモ"})
  assert.equal(refreshed, true)
})

test("revision diff labels removed and added lines and bounds large replacements", () => {
  assert.deepEqual(revisionDiff("a\nb\nc\nd", "a\nB\nc\ne"), [
    {sign:"−",text:"b"}, {sign:"＋",text:"B"}, {sign:" ",text:"c"}, {sign:"−",text:"d"}, {sign:"＋",text:"e"},
  ])
  assert.deepEqual(revisionDiff("", "first"), [{sign:"＋",text:"first"}])
  assert.deepEqual(revisionDiff("same", "same"), [])
  const old = "old\n".repeat(3000), next = "new\n".repeat(3000)
  assert.deepEqual(revisionDiff("start\n"+old+"end", "start\n"+next+"end"),
    [{sign:"−",text:old.trim()}, {sign:"＋",text:next.trim()}])
})

test("revision diff preserves repeated context, blank lines and a trailing newline across line endings", () => {
  assert.deepEqual(revisionDiff("本文\r\n末尾", "本文\n末尾"), [])
  assert.deepEqual(revisionDiff("見出し\r\n旧\r\n\r\n見出し\r\n尾", "見出し\n新\n\n見出し\n尾\n"), [
    { sign: "−", text: "旧" }, { sign: "＋", text: "新" },
    { sign: " ", text: "" }, { sign: " ", text: "見出し" }, { sign: " ", text: "尾" },
    { sign: "＋", text: "" },
  ])
  assert.deepEqual(revisionDiff("全削除", ""), [{ sign: "−", text: "全削除" }])
})

test("large revision replacements keep both complete changed blocks without duplicating the common edges", () => {
  const before = Array.from({ length: 500 }, (_, i) => "旧" + i).join("\n")
  const after = Array.from({ length: 500 }, (_, i) => "新" + i).join("\n")
  const frame = (body: string) => "先頭\n" + body + "\n末尾"
  assert.deepEqual(revisionDiff(frame(before), frame(after)), [
    { sign: "−", text: before }, { sign: "＋", text: after },
  ])
  const insertion = "行\n".repeat(1500) + "末尾"
  assert.deepEqual(revisionDiff("", insertion), [{ sign: "＋", text: insertion }])
})

test("sheet details never offer page revisions", async t => {
  const f = await fixture(t, s => { s.api = async () => ({ document: { id:"1", content_format:"sheet" } }) })
  assert.doesNotMatch(f.container.textContent, /変更履歴/)
})

const item = { id:"7", title:"前の見出し", source:"bot", created_at:"2026-01-01T15:30:00Z" }
function withHistory(s) {
  const original = s.api
  s.confirm = opts => { s.dialog = opts; return true }
  s.api = async (path, owner, options) => {
    if (path.endsWith("/restore")) {
      s.restore = { path, owner, body: JSON.parse(options.body) }
      return { document: {} }
    }
    if (path.endsWith("/revisions")) return { revisions: [{...item, excerpt_preview:"前の行"}] }
    if (path.endsWith("/revisions/7")) return {
      revision: { ...item, excerpt:"前の行" },
      current: { title:"今の見出し", excerpt:"今の行", updated_at:"2026-01-02T01:02:03.456789Z" },
    }
    return original(path, owner)
  }
}

test("page history compares with the latest server version, confirms and reloads", async t => {
  const f = await fixture(t, withHistory)
  await f.press("変更履歴")
  const row = [...f.container.querySelectorAll("button")].find(b => b.textContent.includes("Bot追記"))
  assert.match(row.textContent, /0:30:00/)
  await act(async () => row.click())
  assert.match(f.container.textContent, /−前の見出し＋今の見出し/)
  assert.match(f.container.textContent, /−前の行＋今の行/)
  await f.press("この版に戻す")
  assert.equal(f.s.dialog.title, "この版に戻しますか？")
  assert.deepEqual(f.s.restore, { path:"/api/v1/documents/1/revisions/7/restore", owner:"owner-a",
    body:{expected_updated_at:"2026-01-02T01:02:03.456789Z"} })
  assert.equal(f.s.calls.filter(c => c.path === "/api/v1/documents/1").length, 2)
})

test("offline comparison cannot restore", async t => {
  const f = await fixture(t, s => { withHistory(s); s.offline = true })
  await f.press("変更履歴")
  const row = [...f.container.querySelectorAll("button")].find(b => b.textContent.includes("Bot追記"))
  await act(async () => row.click())
  assert.ok([...f.container.querySelectorAll("button")].find(b => b.textContent.includes("この版に戻す")).disabled)
})

test("empty history and conflicts never overwrite a newer document", async t => {
  const f = await fixture(t, s => {
    withHistory(s)
    const api = s.api
    s.api = async (path, owner, options) => {
      if (path.endsWith("/revisions") && !s.ready) return { revisions: [] }
      if (path.endsWith("/restore")) {
        throw new ApiException(409, {code:"document_conflict", message:"conflict"})
      }
      return api(path, owner, options)
    }
  })
  await f.press("変更履歴")
  assert.match(f.container.textContent, /まだ変更履歴はありません/)
  await f.press("ドキュメントに戻る")
  f.s.ready = true
  await f.press("変更履歴")
  const row = [...f.container.querySelectorAll("button")].find(b => b.textContent.includes("Bot追記"))
  await act(async () => row.click())
  await f.press("この版に戻す")
  assert.match(f.container.textContent, /別の端末で更新されています/)
  await f.press("再読み込み")
  assert.match(f.container.textContent, /保存済み本文/)
})


test("review sharing menu is absent for protected and sheet documents",async t=>{
 for(const options of [{protected:true},{contentFormat:"sheet"}]) {
  const f=await fixture(t,s=>Object.assign(s,options))
  assert.ok(![...f.container.querySelectorAll("button")].some(b=>b.textContent.includes("確認用リンクを共有")))
 }
})

test("review sharing opens from the ordinary page actions menu", async t => {
  const f = await fixture(t)
  const summary = f.container.querySelector('summary[aria-label="その他の操作"]')
  assert.ok(summary)
  await act(async () => summary.click())
  assert.equal(summary.closest("details").open, true)
  await f.press("確認用リンクを共有")
  assert.equal(summary.closest("details").open, false)
  assert.match(f.container.querySelector("dialog[open]").textContent, /確認してリンクを発行/)
  assert.ok(f.s.calls.some(c => c.path.endsWith("/review_share") && c.owner === "owner-a"))
})
