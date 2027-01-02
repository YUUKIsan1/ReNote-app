import assert from "node:assert/strict"
import { after, test } from "node:test"
import { createRequire } from "node:module"
import { mkdtempSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { fileURLToPath } from "node:url"
const frontend=fileURLToPath(new URL("../../../",import.meta.url)),req=createRequire(join(frontend,"package.json")),{build,stop}=req("esbuild"),dir=mkdtempSync(join(tmpdir(),"renote-share-worker-"))
await build({absWorkingDir:frontend,outfile:join(dir,"worker.cjs"),platform:"node",format:"cjs",bundle:true,logLevel:"silent",entryPoints:[join(frontend,"src/app/sw.ts")],plugins:[{name:"worker",setup(b){b.onResolve({filter:/^serwist$/},()=>({path:"serwist",namespace:"mock"}));b.onLoad({filter:/.*/,namespace:"mock"},()=>({contents:`export class NetworkFirst{};export class NetworkOnly{};export class CacheFirst{};export class ExpirationPlugin{};export class StaleWhileRevalidate{};export class Serwist{constructor(config){globalThis.__shareWorker.config=config}addEventListeners(){}async matchPrecache(){return new Response('offline shell')}};`}))}}]})
const listeners=new Map(),cache=new Map(),s={enabled:true,config:null,offline:false,fetches:[]}
globalThis.__shareWorker=s
Object.defineProperty(globalThis,"self",{configurable:true,value:{location:{origin:"https://app.example"},registration:{navigationPreload:{disable:async()=>{s.enabled=false}}},addEventListener:(name,fn)=>listeners.set(name,fn)}})
Object.defineProperty(globalThis,"caches",{configurable:true,value:{open:async()=>({match:async key=>cache.get(key)?.clone(),put:async(key,response)=>{cache.set(key,response.clone())}})}})
const originalFetch=globalThis.fetch
globalThis.fetch=async request=>{s.fetches.push(request);if(s.offline)throw Error("offline");return new Response("<html>query-free shell</html>",{headers:{"Content-Type":"text/html"}})}
req(join(dir,"worker.cjs"))
after(()=>{globalThis.fetch=originalFetch;stop();rmSync(dir,{recursive:true,force:true})})
test("an upgraded registration disables previously enabled navigation preload",async()=>{
 let pending;listeners.get("activate")({waitUntil:p=>{pending=p}});await pending
 assert.equal(s.enabled,false);assert.equal(s.config.navigationPreload,false)
})
test("warmup prepares the first offline share without sending message payload as content",async()=>{
 let pending;listeners.get("message")({data:{type:"RENOTE_WARM_SHARE_SHELL",text:"not forwarded"},waitUntil:p=>{pending=p}});await pending
 assert.ok(cache.has("https://app.example/share"));assert.equal(s.fetches[0].url,"https://app.example/share")
 s.offline=true
 const request=new Request("https://app.example/share?text=fixture-note");Object.defineProperty(request,"destination",{value:"document"})
 const route=s.config.runtimeCaching.find(route=>route.matcher({request,url:new URL(request.url)}))
 assert.match(await(await route.handler({request})).text(),/query-free shell/)
 assert.deepEqual([...cache.keys()],["https://app.example/share"])
 cache.clear()
 assert.equal(await(await route.handler({request})).text(),"offline shell")
 s.offline=false
})

test("review navigation never falls back to the private precache or reflects the link", async () => {
  const url = new URL("https://app.example/s/ExampleShareToken1234567/?source=fixture")
  const request = new Request(url)
  const find = request => s.config.runtimeCaching.find(route => route.matcher({ request, url: new URL(request.url) }))
  request.headers.set("RSC", "1")
  assert.equal(find(request), undefined)
  request.headers.delete("RSC")
  Object.defineProperty(request, "destination", { value: "document" })
  const route = find(request)
  assert.ok(route)
  const fallback = s.config.fallbacks.entries[0]
  assert.equal(fallback.matcher({ request }), false)
  const previous = globalThis.fetch
  try {
    for (const status of [200, 404]) {
      const original = new Response("network", { status })
      globalThis.fetch = async () => original
      assert.equal(await route.handler({ request }), original)
    }
    globalThis.fetch = async () => new Response("upstream failure", { status: 502 })
    const response = await route.handler({ request })
    assert.equal(response.status, 503)
    assert.match(response.headers.get("Cache-Control"), /private, no-store/)
    assert.match(response.headers.get("X-Robots-Tag"), /noindex/)
    assert.equal(response.headers.get("Referrer-Policy"), "no-referrer")
    assert.match(response.headers.get("Content-Security-Policy"), /default-src 'none'/)
    assert.doesNotMatch(await response.text(), /ExampleShareToken|source=fixture|upstream failure|<script|送信待ち/)
  } finally {
    globalThis.fetch = previous
  }
})

test("background sync skips review tabs and still notifies private tabs", async () => {
  const sent = []
  self.clients = {
    matchAll: async () => ["/s/ExampleShareToken1234567?source=fixture", "/memos"].map(path => ({
      url: new URL(path, self.location.origin).href,
      postMessage: message => sent.push([path, message.type]),
    })),
  }
  let pending
  listeners.get("sync")({ tag: "renote-outbox", waitUntil: promise => { pending = promise } })
  await pending
  assert.deepEqual(sent, [["/memos", "RENOTE_OUTBOX_FLUSH"]])
})

test("offline POST is handled locally without fetching or caching shared data",async()=>{
  const url=new URL("/share/receive",self.location.origin)
  const request=new Request(url,{method:"POST",body:new URLSearchParams({text:"example"})})
  Object.defineProperty(request,"destination",{value:"document"})
  const route=s.config.runtimeCaching.find(r=>r.method==="POST"&&r.matcher({url,request}))
  assert.ok(route)
  const before=s.fetches.length
  s.offline=true
  try {
    const response=await route.handler({request})
    assert.equal(response.status,200)
    assert.match(await response.text(),/location.replace\("\/share"\)/)
    assert.equal(s.fetches.length,before)
    assert.equal(cache.size,0)
  } finally {s.offline=false}
})
