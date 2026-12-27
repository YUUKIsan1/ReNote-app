import assert from "node:assert/strict"
import { test } from "node:test"
import { shareShellKey, shareShellRequest, handleShareShell } from "./share-shell.ts"

const origin = "https://app.example"
const request = (search = "?title=sample&text=private&url=https%3A%2F%2Fexample.com#hash", rsc = false) => new Request(origin + "/share" + search, { headers: { ...(rsc ? { RSC: "1" } : {}), "Next-Url": "/share?text=private", "Next-Router-State-Tree": "private", Referer: origin + "/share?text=private" } })
const shell = (rsc = false) => new Response(rsc ? "shell-rsc" : "<html>shell</html>", { headers: { "Content-Type": rsc ? "text/x-component" : "text/html" } })
function fixture(fetcher: (r: Request) => Promise<Response>) {
  const cache = new Map<string, Response>(), fetched: Request[] = []
  return { cache, fetched, deps: {
    fetch: async (r: Request) => { fetched.push(r); return fetcher(r) },
    match: async (key: string) => cache.get(key)?.clone(),
    put: async (key: string, response: Response) => { cache.set(key, response.clone()) },
  } }
}
test("share shell has a fixed clean key and a clean network request, with separate RSC", () => {
  const req = request()
  assert.equal(shareShellKey(req), origin + "/share")
  assert.equal(shareShellKey(request("?text=another", true)), origin + "/share?__rsc=1")
  const clean = shareShellRequest(req)
  assert.equal(clean.url, origin + "/share")
  assert.equal(clean.redirect, "manual")
  assert.equal(clean.referrerPolicy, "no-referrer")
  for (const header of ["Referer", "Next-Url", "Next-Router-State-Tree"]) assert.equal(clean.headers.has(header), false)
})
test("offline queries reuse the clean shell without putting share content in cache", async () => {
  let offline = false
  const f = fixture(async () => { if (offline) throw Error("offline"); return shell() })
  await handleShareShell(request(), f.deps)
  offline = true
  const req = request("?text=second")
  assert.equal(await (await handleShareShell(req, f.deps)).text(), "<html>shell</html>")
  assert.equal(req.url, origin + "/share?text=second")
  assert.deepEqual([...f.cache.keys()], [origin + "/share"])
  assert.ok(f.fetched.every(r => r.url === origin + "/share"))
})
test("auth redirect retains the original login next and is never cached", async () => {
  const f = fixture(async () => new Response(null, { status: 307, headers: { Location: origin + "/login?next=%2Fshare" } }))
  const req = request()
  const response = await handleShareShell(req, f.deps)
  const login = new URL(response.headers.get("Location")!)
  assert.equal(login.pathname, "/login")
  assert.equal(login.searchParams.get("next"), "/share" + new URL(req.url).search)
  assert.equal(f.cache.size, 0)
})
test("bad responses cannot replace a known clean shell", async () => {
  for (const response of [new Response("error", { status: 503 }), new Response("not html"), shell(true)]) {
    const f = fixture(async () => response)
    f.cache.set(origin + "/share", shell())
    assert.equal(await (await handleShareShell(request(), f.deps)).text(), "<html>shell</html>")
    assert.equal(f.cache.size, 1)
  }
})
test("timeout uses the cached shell; an offline cache miss fails for the existing fallback", async () => {
  const f = fixture(() => new Promise(() => {}))
  f.cache.set(origin + "/share", shell())
  assert.match(await (await handleShareShell(request(), f.deps, 10)).text(), /shell/)
  const miss = fixture(async () => { throw Error("offline") })
  await assert.rejects(handleShareShell(request(), miss.deps), /offline/)
})
