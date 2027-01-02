import { IDBFactory } from "fake-indexeddb"
import assert from "node:assert/strict"
import { after, test } from "node:test"
import { createRequire } from "node:module"
import { mkdtempSync, rmSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { fileURLToPath } from "node:url"

const frontend = fileURLToPath(new URL("../../../", import.meta.url)), req = createRequire(join(frontend, "package.json"))
const { build, stop } = req("esbuild"), { Window } = req("happy-dom"), dir = mkdtempSync(join(tmpdir(), "renote-share-ui-"))
const provider = name => `export const ${name}=({children})=>children`
const mocks = {
  "next/dynamic": "export default () => () => null",
  "next/navigation": "export const usePathname=()=>window.location.pathname",
  "@/lib/navigation/history-guard": "export const setPopStateGuard=()=>{}",
  "@/lib/supabase/env": "export const hasSupabasePublicEnv=()=>true",
  "@/lib/use-is-desktop": "export const useIsDesktop=()=>false",
  "@/lib/navigation/mobile-keyboard": "export const useMobileKeyboardOpen=()=>false",
  "@/lib/tasks/create-draft": "export const watchTaskDraftExpiry=()=>({stop(){}}),reconcileTaskCreateDraft=()=>{}",
  "@/components/layout/MobileAppChrome": "export const MobileHeader=()=>null,MobileNavigation=()=>null",
  "@/components/layout/Sidebar": "export const Sidebar=()=>null,TopBar=()=>null",
  "@/components/common/OutboxStatusBar": "export const OutboxStatusBar=()=>null",
  "@/components/common/RouteLoadingSkeleton": "export const RouteLoadingSkeleton=()=>null",
  "@/components/tasks/TaskCreateDock": "export const TaskCreateDock=()=>null",
  "@/components/dashboard/CreateFab": "export const CreateFab=()=>null",
  "@/lib/auth/guest-gate": provider("GuestGateProvider"),
  "@/components/memos/QuickMemoProvider": provider("QuickMemoProvider"),
  "@/components/bot/BotRequestDockProvider": provider("BotRequestDockProvider"),
  "@/components/tasks/TaskPopupProvider": provider("TaskPopupProvider"),
  "@/components/onboarding/OnboardingGate": provider("OnboardingGate"),
  "@/lib/notifications-context": provider("NotificationsProvider"),
  "@/components/journal/JournalReminderProvider": provider("JournalReminderProvider"),

  "next/link": `import React from 'react';export default function Link({children,...props}){return <a {...props}>{children}</a>}`,
  "@/lib/api/client": `export class ApiException extends Error{};export const readFreshBrowserSessionUserId=async()=>globalThis.__share.owner;`,
  "@/lib/supabase/client": `export const createSupabaseBrowserClient=()=>({auth:{getSession:async()=>({data:{session:null}}),onAuthStateChange(cb){globalThis.__share.listeners.add(cb);return{data:{subscription:{unsubscribe(){globalThis.__share.listeners.delete(cb)}}}}}}});`,
  "@/lib/api/memos": `export const createMemo=(input,owner)=>globalThis.__share.save('memo',input,owner);`,
  "@/lib/api/tasks": `export const createTask=(input,owner)=>globalThis.__share.save('task',input,owner);`,
  "@/lib/supabase/proxy": `export const updateSession=async()=>({user:globalThis.__share.owner?{}:null,response:{cookies:{getAll:()=>[]}}});`,
  "@serwist/turbopack": `export const withSerwist=config=>config;`,
}
await build({absWorkingDir:frontend,outfile:join(dir,"ui.cjs"),platform:"node",format:"cjs",bundle:true,logLevel:"silent",define:{"import.meta.url":JSON.stringify(new URL("../../../next.config.ts",import.meta.url).href)},stdin:{resolveDir:frontend,loader:"tsx",contents:`export{act,createElement,StrictMode}from'react';export{createRoot}from'react-dom/client';export{reconcileEditor}from'./src/lib/share/editor';export{AppShell}from'./src/components/layout/AppShell';export{ShareShellWarmup}from'./src/components/pwa/ShareShellWarmup';export{ShareTargetClient}from'./src/components/share/ShareTargetClient';export{QueuedOfflineError,sendOrQueue,enqueueOutbox,listOutbox}from'./src/lib/pwa/outbox';export{proxy}from'./src/proxy';export{NextRequest}from'next/server';export{default as manifest}from'./src/app/manifest';export{default as config}from'./next.config';`},plugins:[{name:"share-ui",setup(b){
  b.onResolve({filter:/^(?:react|react-dom|next\/server)(?:\/.*)?$/},a=>({path:req.resolve(a.path),external:true}))
  b.onResolve({filter:/.*/},a=>Object.hasOwn(mocks,a.path)?{path:a.path,namespace:"mock"}:undefined)
  b.onLoad({filter:/.*/,namespace:"mock"},a=>({contents:mocks[a.path],loader:"tsx",resolveDir:frontend}))
}}]})
const win = new Window({url:"https://app.example/share"})
for(const name of ["document","navigator","HTMLElement","HTMLInputElement","Element","Node","Event","MouseEvent"]) Object.defineProperty(globalThis,name,{configurable:true,value:win[name]})
Object.defineProperty(globalThis,"window",{configurable:true,value:win})
globalThis.IS_REACT_ACT_ENVIRONMENT=true
const {act,createElement,StrictMode,createRoot,reconcileEditor,AppShell,ShareShellWarmup,ShareTargetClient,QueuedOfflineError,sendOrQueue,enqueueOutbox,listOutbox,proxy,NextRequest,manifest,config}=req(join(dir,"ui.cjs"))
after(()=>{stop();win.happyDOM.close();rmSync(dir,{recursive:true,force:true})})
async function fixture(t,options={}){
  const search=options.search??new URLSearchParams({title:"記事を読む",text:"確認する本文",url:"https://example.com/read"}).toString()
  win.sessionStorage.clear()
  win.history.replaceState({router:"keep"},"","/share"+(options.legacy??""))
  if(search) win.sessionStorage.setItem("renote.share.pending",JSON.stringify({owner:"owner-a",expires:Date.now()+600000,body:search,...options.pendingShare}))
  const s={owner:"owner-a",listeners:new Set(),writes:[],offline:false,fail:false,pending:null,...options}
  s.save=async(kind,input,owner)=>{s.writes.push({kind,input,owner});if(s.pending)await s.pending;if(s.offline)throw new QueuedOfflineError();if(s.fail)throw Error("failure");return{id:"1"}}
  globalThis.__share=s
  const container=document.createElement("div");document.body.append(container);const root=createRoot(container)
  const navigate = async (path = "/share") => {
    win.history.replaceState(win.history.state, "", path)
    const page = path === "/share" ? createElement(ShareTargetClient) : null
    await act(async () => root.render(createElement(StrictMode, null,
      createElement(ShareShellWarmup), createElement(AppShell, null, page))))
  }
  if (options.shell) await navigate()
  else await act(async()=>root.render(createElement(StrictMode,null,createElement(options.warmup ? ShareShellWarmup : ShareTargetClient))))
  t.after(async()=>{await act(()=>root.unmount());reconcileEditor(null);container.remove()})
  const click=async label=>{const button=[...container.querySelectorAll("button")].find(b=>b.textContent===label);assert.ok(button,label);await act(async()=>{button.click();button.click()})}
  const input=async(selector,value)=>{const el=container.querySelector(selector);assert.ok(el);await act(async()=>{Object.getOwnPropertyDescriptor(el.tagName==="TEXTAREA"?win.HTMLTextAreaElement.prototype:win.HTMLInputElement.prototype,"value").set.call(el,value);el.dispatchEvent(new win.Event("input",{bubbles:true}))})}
  return{s,container,click,input,navigate}
}
test("share is protected and legacy data never enters login or history",async t=>{
  const f=await fixture(t,{owner:null,legacy:"?text=private"})
  assert.equal(f.container.querySelector("textarea"),null)
  const next="/share?title=fixture&text=example%20note&url=https%3A%2F%2Fexample.com"
  const response=await proxy(new NextRequest("https://app.example"+next))
  assert.equal(new URL(response.headers.get("location")).searchParams.get("next"),"/share")
  assert.equal(new URL(f.container.querySelector("a").href).searchParams.get("next"),"/share")
  assert.equal(win.location.search,"")
})
test("StrictMode restores a tab-bound POST once and preserves existing history state",async t=>{
  const f=await fixture(t)
  assert.equal(f.container.querySelector("textarea").value,"記事を読む\n確認する本文\nhttps://example.com/read")
  assert.equal(f.container.querySelector("input").value,"記事を読む")
  assert.equal(win.location.search,"")
  assert.deepEqual(win.history.state,{router:"keep"})
})
test("memo saves once with quick mode and a pinned owner, then links to its list",async t=>{
  const f=await fixture(t)
  await f.input("textarea","編集したメモ")
  await f.click("メモに保存")
  assert.deepEqual(f.s.writes,[{kind:"memo",owner:"owner-a",input:{memo_text:"編集したメモ",mode:"quick"}}])
  assert.equal(win.sessionStorage.getItem("renote.share.pending"),null)
  assert.match(f.container.textContent,/メモに保存しました/)
  assert.equal(f.container.querySelector('a[href="/memos"]').textContent,"メモ一覧へ")
})
test("task uses editable title, source text and safe external URL exactly once",async t=>{
  const f=await fixture(t)
  await f.input("input","次に読む")
  await f.input("textarea","編集した本文")
  await f.click("タスクとして保存")
  assert.deepEqual(f.s.writes,[{kind:"task",owner:"owner-a",input:{title:"次に読む",source_memo_text:"編集した本文\nhttps://example.com/read",delegation_type:"other",time_budget_minutes:30,external_url:"https://example.com/read"}}])
  assert.match(f.container.textContent,/タスクとして保存しました/)
  assert.ok(f.container.querySelector('a[href="/tasks"]'))
})
for(const kind of ["メモに保存","タスクとして保存"])test(`${kind}: queued save is not an error or a server success`,async t=>{
  const f=await fixture(t,{offline:true})
  await f.click(kind)
  assert.equal(f.s.writes.length,1)
  assert.equal(win.sessionStorage.getItem("renote.share.pending"),null)
  assert.match(f.container.textContent,/オンライン復帰時に送信/)
  assert.doesNotMatch(f.container.textContent,/保存しました/)
  assert.equal(f.container.querySelector('[role="alert"]'),null)
})
test("failure keeps input and permits a deliberate retry; pending save blocks both buttons",async t=>{
  let finish
  const f=await fixture(t,{fail:true,pending:new Promise(resolve=>{finish=resolve})})
  await f.click("メモに保存")
  assert.ok([...f.container.querySelectorAll("button")].every(b=>b.disabled))
  await act(async()=>finish())
  assert.match(f.container.querySelector('[role="alert"]').textContent,/入力を残しています/)
  assert.match(f.container.querySelector("textarea").value,/確認する本文/)
  f.s.fail=false;f.s.pending=null
  await f.click("メモに保存")
  assert.equal(f.s.writes.length,2)
})
test("owner switch hides shared input and blocks saving without an auth event race",async t=>{
  const f=await fixture(t)
  f.s.owner="owner-b"
  await f.click("メモに保存")
  assert.equal(f.s.writes.length,0)
  assert.equal(f.container.querySelector("textarea"),null)
  assert.match(f.container.textContent,/アカウントが変わりました/)
})
test("empty share accepts pasted content and unsafe URL stays plain text",async t=>{
  const f=await fixture(t,{search:""})
  assert.ok([...f.container.querySelectorAll("button")].every(b=>b.disabled))
  await f.input("textarea",'<img src=x onerror="alert(1)">\nhttps://user:pass@example.com/')
  await f.input("input","読む")
  assert.equal(f.container.querySelector("img"),null)
  await f.click("タスクとして保存")
  assert.equal(f.s.writes[0].input.external_url,undefined)
})
test("invalid explicit URL is never substituted with a URL from text",async t=>{
  const f=await fixture(t,{search:new URLSearchParams({title:"読む",text:"https://example.com/read",url:"javascript:alert(1)"}).toString()})
  await f.click("タスクとして保存")
  assert.equal(f.s.writes[0].input.external_url,undefined)
  assert.match(f.s.writes[0].input.source_memo_text,/javascript:/)
})
test("manifest adds POST text sharing and keeps its existing launch and assets",()=>{
  const m=manifest()
  assert.deepEqual(m.share_target,{action:"/share/receive",method:"POST",enctype:"application/x-www-form-urlencoded",params:{title:"title",text:"text",url:"url"}})
  assert.equal(m.id,"/");assert.equal(m.start_url,"/dashboard");assert.equal(m.name,"ReNote");assert.equal(m.icons.length,4);assert.equal(m.shortcuts.length,4);assert.equal(m.screenshots.length,3)
})
test("share and login receive no-referrer and private no-store headers",async()=>{
  const headers=await config.headers()
  for(const source of ["/share","/share/receive","/login"]){const entry=headers.find(h=>h.source===source);assert.ok(entry);assert.ok(entry.headers.some(h=>h.key==="Referrer-Policy"&&h.value==="no-referrer"));assert.ok(entry.headers.some(h=>h.key==="Cache-Control"&&h.value.includes("private, no-store")))}
  const shellless=readFileSync(join(frontend,"src/lib/app-shell-paths.ts"),"utf8")
  assert.doesNotMatch(shellless,/"\/share"/)
})


test("text-only sharing retains the source URL when the task body is edited",async t=>{
  const f=await fixture(t,{search:new URLSearchParams({text:"読む https://example.com/read"}).toString()})
  await f.input("textarea","確認する")
  await f.click("タスクとして保存")
  assert.equal(f.s.writes[0].input.source_memo_text,"確認する\nhttps://example.com/read")
  assert.equal(f.s.writes[0].input.external_url,"https://example.com/read")
})

for(const pendingShare of [{owner:"owner-b"},{expires:Date.now()-1000}])test("foreign or expired content is discarded "+JSON.stringify(pendingShare),async t=>{
  const f=await fixture(t,{pendingShare,legacy:"?text=private"})
  assert.equal(f.container.querySelector("textarea").value,"")
  assert.equal(win.sessionStorage.getItem("renote.share.pending"),null)
})
test("cancel clears both the editor and the handoff",async t=>{
  const f=await fixture(t)
  await f.click("共有を取り消す")
  assert.equal(win.sessionStorage.getItem("renote.share.pending"),null)
  assert.doesNotMatch(f.container.textContent,/確認する本文/)
  assert.equal(f.s.writes.length,0)
})
test("the same account can resume after reauthentication, another cannot",async t=>{
  const f=await fixture(t,{owner:null})
  assert.equal(f.container.querySelector("textarea"),null)
  await act(async()=>{for(const cb of f.s.listeners)cb("SIGNED_IN",{user:{id:"owner-a"}})})
  assert.match(f.container.querySelector("textarea").value,/確認する本文/)
  await act(async()=>{for(const cb of f.s.listeners)cb("SIGNED_IN",{user:{id:"owner-b"}})})
  assert.equal(f.container.querySelector("textarea"),null)
  assert.equal(win.sessionStorage.getItem("renote.share.pending"),null)
})
test("POST intake reaches the handler without proxy forwarding its body to login",async()=>{
  globalThis.__share={owner:null}
  const response=await proxy(new NextRequest("https://app.example/share/receive",{method:"POST",body:"text=private"}))
  assert.equal(response.headers.get("location"),null)
})

test("expiry clears an open editor and the pending body",async t=>{
  const f=await fixture(t,{pendingShare:{expires:Date.now()+150}})
  assert.match(f.container.querySelector("textarea").value,/確認する本文/)
  await act(async()=>{await new Promise(resolve=>setTimeout(resolve,200))})
  assert.equal(f.container.querySelector("textarea").value,"")
  assert.equal(win.sessionStorage.getItem("renote.share.pending"),null)
  assert.match(f.container.textContent,/有効期限/)
})
for (const warmup of [false, true]) {
  test(`early expiry timer retries for the ${warmup ? "pending share" : "open editor"}`, async t => {
    let now = Date.now()
    const expires = now + 30_000
    t.mock.method(Date, "now", () => now)
    const timers = new Map()
    const setTimer = win.setTimeout.bind(win)
    const clearTimer = win.clearTimeout.bind(win)
    t.mock.method(win, "setTimeout", (callback, delay, ...args) => {
      if (delay !== 30_000 && delay !== 1) return setTimer(callback, delay, ...args)
      timers.set(callback, delay)
      return callback
    })
    t.mock.method(win, "clearTimeout", id => {
      if (!timers.delete(id)) clearTimer(id)
    })
    const fire = async delay => {
      const callback = [...timers.keys()].find(fn => timers.get(fn) === delay)
      assert.ok(callback, `expected a timer for ${delay} ms`)
      timers.delete(callback)
      await act(async () => callback())
    }
    const f = await fixture(t, { warmup, pendingShare: { expires } })
    now = expires - 1
    await fire(30_000)
    assert.ok(win.sessionStorage.getItem("renote.share.pending"))
    if (!warmup) assert.match(f.container.querySelector("textarea").value, /確認する本文/)
    now = expires
    await fire(1)
    assert.equal(win.sessionStorage.getItem("renote.share.pending"), null)
    if (!warmup) {
      assert.equal(f.container.querySelector("textarea").value, "")
      assert.match(f.container.textContent, /有効期限/)
    }
  })
}
test("signed-out tabs discard pending input",async t=>{
  const f=await fixture(t)
  await act(async()=>{for(const cb of f.s.listeners)cb("SIGNED_OUT",null)})
  assert.equal(win.sessionStorage.getItem("renote.share.pending"),null)
  assert.equal(f.container.querySelector("textarea"),null)
})

test("account changes in another tab discard a pending share during login", async t => {
  const { observeShareAccount, watchPendingShare } = await import("./pending.ts")
  const { SHARE_OWNER, PENDING_SHARE } = await import("./handoff.ts")
  const f = await fixture(t, { owner: null })
  observeShareAccount(null, false)
  const stop = watchPendingShare()
  t.after(() => stop?.())
  assert.ok(win.sessionStorage.getItem(PENDING_SHARE))
  await act(async () => win.dispatchEvent(new win.StorageEvent("storage", { key: SHARE_OWNER, newValue: "owner-b" })))
  assert.equal(win.sessionStorage.getItem(PENDING_SHARE), null)
  await act(async () => {
    for (const cb of f.s.listeners) cb("SIGNED_IN", { user: { id: "owner-a" } })
  })
  assert.equal(f.container.querySelector("textarea").value, "")
  assert.equal(f.s.writes.length, 0)
})

async function authEvent(f, event, id = null) {
  await act(async () => {
    for (const cb of f.s.listeners) cb(event, id ? { user: { id } } : null)
  })
}

test("empty initial session after offline read suspends edits until the same owner returns", async t => {
  const f = await fixture(t, { offline: true })
  await f.input("textarea", "保存前の編集")
  const check = Promise.withResolvers()
  f.s.owner = check.promise
  await authEvent(f, "INITIAL_SESSION")
  assert.equal(f.container.querySelector("textarea"), null)
  assert.ok(win.sessionStorage.getItem("renote.share.pending"))
  await act(async () => check.resolve("owner-a"))
  assert.equal(f.container.querySelector("textarea")?.value, "保存前の編集")
  assert.equal(f.s.writes.length, 0)
})

test("empty initial session before offline read rechecks and ignores the older result", async t => {
  const old = Promise.withResolvers()
  const f = await fixture(t, { owner: old.promise, offline: true })
  f.s.owner = "owner-a"
  await authEvent(f, "INITIAL_SESSION")
  await act(async () => old.resolve("owner-b"))
  assert.match(f.container.querySelector("textarea")?.value ?? "", /確認する本文/)
})

test("an unresolved recheck keeps the handoff hidden until same-owner sign-in", async t => {
  const f = await fixture(t)
  f.s.owner = null
  await authEvent(f, "INITIAL_SESSION")
  assert.equal(f.container.querySelector("textarea"), null)
  assert.ok(win.sessionStorage.getItem("renote.share.pending"))
  await authEvent(f, "SIGNED_IN", "owner-a")
  assert.match(f.container.querySelector("textarea")?.value ?? "", /確認する本文/)
})

test("an empty initial event in another tab leaves the shared account marker intact", async t => {
  const key = "renote.share.owner"
  win.localStorage.setItem(key, "owner-a")
  t.after(() => win.localStorage.removeItem(key))
  const f = await fixture(t, { owner: null, warmup: true })
  await authEvent(f, "INITIAL_SESSION")
  assert.equal(win.localStorage.getItem(key), "owner-a")
  f.s.owner = "owner-b"
  await authEvent(f, "INITIAL_SESSION")
  assert.equal(win.localStorage.getItem(key), "owner-b")
  assert.equal(win.sessionStorage.getItem("renote.share.pending"), null)
  await authEvent(f, "SIGNED_OUT")
  assert.equal(win.localStorage.getItem(key), null)
})

for (const event of ["SIGNED_OUT", "SIGNED_IN"]) {
  test("late offline recheck cannot reverse " + event, async t => {
    const f = await fixture(t)
    const check = Promise.withResolvers()
    f.s.owner = check.promise
    await authEvent(f, "INITIAL_SESSION")
    await authEvent(f, event, event === "SIGNED_IN" ? "owner-b" : null)
    await act(async () => check.resolve("owner-a"))
    assert.equal(f.container.querySelector("textarea"), null)
    assert.equal(win.sessionStorage.getItem("renote.share.pending"), null)
  })
}

test("warmup does not publish a stale owner over another tab's account switch", async t => {
  const key = "renote.share.owner"
  const check = Promise.withResolvers()
  const f = await fixture(t, { owner: check.promise, warmup: true })
  t.after(() => win.localStorage.removeItem(key))
  await authEvent(f, "INITIAL_SESSION")
  win.localStorage.setItem(key, "owner-b")
  win.dispatchEvent(new win.StorageEvent("storage", { key, newValue: "owner-b" }))
  await act(async () => check.resolve("owner-a"))
  assert.equal(win.localStorage.getItem(key), "owner-b")
})

for (const [kind, label, path] of [["memo", "メモに保存", "/memos"], ["task", "タスクとして保存", "/tasks"]]) {
  for (const mode of ["online", "offline", "network-error"]) {
    for (const first of ["save", "session", "remount", "completed", "away", "expiry"]) {
      test(`${kind} ${mode}: share lifecycle (${first})`, async t => {
        const shell = first !== "save" && first !== "session"
        const f = await fixture(t, { shell })
        const session = Promise.withResolvers()
        const save = Promise.withResolvers()
        const queued = mode !== "online"
        // Exercise the real outbox with an isolated database and deterministic I/O.
        globalThis.indexedDB = new IDBFactory()
        t.after(() => { delete globalThis.indexedDB })
        let write
        f.s.save = (type, input, owner) => {
          f.s.writes.push({ type, owner })
          write = sendOrQueue({ method: "POST", path: "/api/v1" + path, body: JSON.stringify(input) },
            async () => {
              await save.promise
              if (mode === "network-error") throw Error("Failed to fetch")
              return { id: "1" }
            }, {
              readUserId: async () => owner,
              isOffline: () => mode === "offline",
              enqueue: async (id, item) => { await save.promise; await enqueueOutbox(id, item) },
            })
          return write
        }
        await f.click(label)
        assert.deepEqual(f.s.writes, [{ type: kind, owner: "owner-a" }])
        if (!shell) {
          f.s.owner = session.promise
          await authEvent(f, "INITIAL_SESSION")
        }
        const finishSave = () => act(async () => {
          save.resolve()
          if (queued) await assert.rejects(write, QueuedOfflineError)
          else await write
        })
        const resume = () => act(async () => session.resolve("owner-a"))
        if (shell) {
          const original = f.container.querySelector("textarea")
          if (first === "remount") {
            await authEvent(f, "SIGNED_IN", "owner-a")
            assert.ok(original !== f.container.querySelector("textarea"))
            assert.ok(f.container.querySelector("textarea")?.disabled)
          }
          if (first === "away") await f.navigate("/tasks")
          if (first === "expiry") {
            const deadline = JSON.parse(win.sessionStorage.getItem("renote.share.pending")).expires
            t.mock.method(Date, "now", () => deadline + 1)
            await act(async () => win.dispatchEvent(new win.Event("focus")))
            assert.equal(win.sessionStorage.getItem("renote.share.pending"), null)
            assert.equal(f.container.querySelector("textarea")?.value ?? "", "")
            assert.doesNotMatch(f.container.textContent, /もう一度共有/)
          }
          await finishSave()
          if (first === "away") await f.navigate()
          if (first === "completed") await authEvent(f, "SIGNED_IN", "owner-a")
        } else if (first === "save") {
          await finishSave()
          assert.equal(f.container.querySelectorAll("textarea, button, a").length, 0)
          assert.equal(win.sessionStorage.getItem("renote.share.pending"), null)
          await resume()
        } else {
          await resume()
          assert.ok(f.container.querySelector("textarea")?.disabled)
          await finishSave()
        }
        assert.equal(win.sessionStorage.getItem("renote.share.pending"), null)
        assert.equal(f.container.querySelectorAll("textarea, input, button").length, 0)
        assert.match(f.container.textContent, queued ? /オンライン復帰時に送信/ : /保存しました/)
        assert.ok(f.container.querySelector(`a[href="${path}"]`))
        assert.equal(f.s.writes.length, 1)
        assert.equal((await listOutbox("owner-a")).length, queued ? 1 : 0)
        f.s.owner = "owner-b"
        await authEvent(f, "SIGNED_IN", "owner-b")
        assert.ok(!f.container.querySelector(`a[href="${path}"]`))
        assert.doesNotMatch(f.container.textContent, /保存しました|オンライン復帰時に送信/)
      })
    }
  }
}

for (const event of ["SIGNED_OUT", "SIGNED_IN"]) {
  test("late save cannot erase the next handoff after " + event, async t => {
    const save = Promise.withResolvers()
    const f = await fixture(t, { pending: save.promise })
    await f.click("メモに保存")
    await authEvent(f, event, event === "SIGNED_IN" ? "owner-b" : null)
    const next = JSON.stringify({ owner: "owner-b", body: "text=next", expires: Date.now() + 60000 })
    win.sessionStorage.setItem("renote.share.pending", next)
    await act(async () => save.resolve())
    assert.equal(win.sessionStorage.getItem("renote.share.pending"), next)
    assert.equal(f.container.querySelector('a[href="/memos"], textarea'), null)
  })
}

test("AppShell keeps edits through a same-owner remount and an away/back navigation", async t => {
  const f = await fixture(t, { shell: true })
  await f.input("textarea", "編集中の本文")
  await f.input("input", "編集中のタスク名")
  await authEvent(f, "SIGNED_IN", "owner-a")
  await f.navigate("/tasks")
  await f.navigate()
  assert.doesNotMatch(win.sessionStorage.getItem("renote.share.pending"), /編集中|%E7%B7%A8%E9%9B%86/)
  assert.equal(f.container.querySelector("textarea")?.value, "編集中の本文")
  assert.equal(f.container.querySelector("input")?.value, "編集中のタスク名")
  await f.navigate("/tasks")
  await authEvent(f, "SIGNED_OUT")
  await authEvent(f, "SIGNED_IN", "owner-a")
  await f.navigate()
  assert.equal(f.container.querySelector("textarea")?.value, "")
})

test("AppShell does not let a late save consume a new handoff for the same owner", async t => {
  const save = Promise.withResolvers()
  const f = await fixture(t, { shell: true, pending: save.promise })
  await f.click("メモに保存")
  await f.navigate("/tasks")
  const next = JSON.stringify({ id: "second", owner: "owner-a", body: "text=next", expires: Date.now() + 60000 })
  win.sessionStorage.setItem("renote.share.pending", next)
  await f.navigate()
  await act(async () => save.resolve())
  assert.equal(win.sessionStorage.getItem("renote.share.pending"), next)
  assert.equal(f.container.querySelector("textarea")?.value, "next")
  assert.ok(!f.container.querySelector('a[href="/memos"]'))
})

test("expiry during the owner check never starts a send", async t => {
  const f = await fixture(t, { shell: true })
  const check = Promise.withResolvers()
  f.s.owner = check.promise
  await f.click("メモに保存")
  const deadline = JSON.parse(win.sessionStorage.getItem("renote.share.pending")).expires
  t.mock.method(Date, "now", () => deadline + 1)
  await act(async () => check.resolve("owner-a"))
  assert.equal(f.s.writes.length, 0)
  assert.equal(win.sessionStorage.getItem("renote.share.pending"), null)
  assert.match(f.container.textContent, /有効期限/)
})

test("a failed write after expiry cannot restore input or suggest a retry with the old text", async t => {
  const save = Promise.withResolvers()
  const f = await fixture(t, { shell: true, pending: save.promise, fail: true })
  await f.click("タスクとして保存")
  const deadline = JSON.parse(win.sessionStorage.getItem("renote.share.pending")).expires
  t.mock.method(Date, "now", () => deadline + 1)
  await act(async () => save.resolve())
  assert.match(f.container.textContent, /有効期限/)
  assert.doesNotMatch(f.container.textContent, /入力を残しています|保存しました/)
  assert.equal(f.container.querySelector("textarea")?.value, "")
  assert.equal(f.s.writes.length, 1)
})

test("a remounted pending save cannot be submitted twice or revived after sign-out while away", async t => {
  const save = Promise.withResolvers()
  const f = await fixture(t, { shell: true, pending: save.promise })
  await f.click("メモに保存")
  await f.navigate("/tasks")
  await f.navigate()
  assert.ok(f.container.querySelector("textarea")?.disabled)
  await f.click("タスクとして保存")
  assert.equal(f.s.writes.length, 1)
  await f.navigate("/tasks")
  await authEvent(f, "SIGNED_OUT")
  await act(async () => save.resolve())
  await authEvent(f, "SIGNED_IN", "owner-a")
  await f.navigate()
  assert.equal(f.container.querySelector("textarea")?.value, "")
  assert.ok(!f.container.querySelector('a[href="/memos"]'))
})

test("a second share with identical content survives an older completion before the editor reopens", async t => {
  const save = Promise.withResolvers()
  const f = await fixture(t, { shell: true, pending: save.promise })
  const first = JSON.parse(win.sessionStorage.getItem("renote.share.pending"))
  assert.ok(first.id)
  await f.click("タスクとして保存")
  await f.navigate("/tasks")
  const next = JSON.stringify({ ...first, id: "next" })
  win.sessionStorage.setItem("renote.share.pending", next)
  await act(async () => save.resolve())
  assert.equal(win.sessionStorage.getItem("renote.share.pending"), next)
  await f.navigate()
  assert.match(f.container.querySelector("textarea")?.value ?? "", /確認する本文/)
  assert.equal(f.s.writes.length, 1)
})

test("a different account in another tab clears edits even while the editor is absent", async t => {
  const f = await fixture(t, { shell: true })
  await f.input("textarea", "別のタブからは復元しない")
  await f.navigate("/tasks")
  await act(async () => win.dispatchEvent(new win.StorageEvent("storage", {
    key: "renote.share.owner", newValue: "owner-b",
  })))
  await authEvent(f, "SIGNED_IN", "owner-a")
  await f.navigate()
  assert.equal(f.container.querySelector("textarea")?.value, "")
  assert.equal(win.sessionStorage.getItem("renote.share.pending"), null)
})

for (const [label, key] of [["メモに保存", "memo_text"], ["タスクとして保存", "source_memo_text"]]) {
  test(label + " keeps repeated steps and indentation from preview to request", async t => {
    const text = "出発前\n施錠確認\n\n帰宅後\n施錠確認\n  写真を撮る\n\t記録"
    const f = await fixture(t, { search: new URLSearchParams({ text }).toString() })
    assert.equal(f.container.querySelector("textarea").value, text)
    await f.click(label)
    assert.equal(f.s.writes.length, 1)
    assert.equal(f.s.writes[0].input[key], text)
  })
}

test("memo retains a distinct share URL after a longer path in the preview", async t => {
  const text = "読む https://example.com/10"
  const url = "https://example.com/1"
  const f = await fixture(t, { search: new URLSearchParams({ text, url }).toString() })
  assert.equal(f.container.querySelector("textarea").value, text + "\n" + url)
  await f.click("メモに保存")
  assert.equal(f.s.writes[0].input.memo_text, text + "\n" + url)
})

test("task keeps a distinct source URL when the edited body has a longer path", async t => {
  const url = "https://example.com/1"
  const f = await fixture(t, { search: new URLSearchParams({ text: "参考", url }).toString() })
  await f.input("textarea", "読む https://example.com/10")
  await f.click("タスクとして保存")
  assert.equal(f.s.writes[0].input.source_memo_text, "読む https://example.com/10\n" + url)
  assert.equal(f.s.writes[0].input.external_url, url)
})

test("task does not append the normalized root URL to a text-only share", async t => {
  const text = "読む https://example.com"
  const f = await fixture(t, { search: new URLSearchParams({ text }).toString() })
  await f.click("タスクとして保存")
  assert.equal(f.s.writes[0].input.source_memo_text, text)
  assert.equal(f.s.writes[0].input.external_url, "https://example.com/")
})

for (const [label, key] of [["メモに保存", "memo_text"], ["タスクとして保存", "source_memo_text"]]) {
  test(label + " preserves Markdown without duplicating a parenthesized source URL", async t => {
    const url = "https://example.com/a_(b)"
    const text = "[資料](" + url + ")"
    const f = await fixture(t, { search: new URLSearchParams({ text, url }).toString() })
    assert.equal(f.container.querySelector("textarea").value, text)
    await f.click(label)
    assert.equal(f.s.writes.length, 1)
    assert.equal(f.s.writes[0].input[key], text)
  })
}

test("a text-only task excludes the wrapper from the link and keeps the original note", async t => {
  const url = "https://example.com/a_(b)"
  const text = "読む (" + url + ")"
  const f = await fixture(t, { search: new URLSearchParams({ text }).toString() })
  await f.click("タスクとして保存")
  assert.equal(f.s.writes[0].input.external_url, url)
  assert.equal(f.s.writes[0].input.source_memo_text, text)
})

for (const [label, key] of [["メモに保存", "memo_text"], ["タスクとして保存", "source_memo_text"]]) {
  for (const explicit of [false, true]) {
    test(label + " ignores a previous paragraph's opening parenthesis " + (explicit ? "with source URL" : "in text alone"), async t => {
      const url = "https://example.com/a)b"
      const text = "半角の開始記号は『(』\n\n参照 " + url
      const search = new URLSearchParams(explicit ? { text, url } : { text })
      const f = await fixture(t, { search: search.toString() })
      assert.equal(f.container.querySelector("textarea").value, text)
      await f.click(label)
      assert.equal(f.s.writes.length, 1)
      assert.equal(f.s.writes[0].input[key], text)
      if (key === "source_memo_text") assert.equal(f.s.writes[0].input.external_url, url)
    })
  }
}
