import { build } from "esbuild"

// Each tab runs its own React tree, API client and real IndexedDB connections.
// Only authentication, Next navigation and the remote API are fixtures.
function installApi() {
  const id = location.search.slice(1)
  const original = { id, status: "stored", memo_text: "private-" + id, created_at: "2026-12-27T01:00:00Z" }
  const locked = { ...original, memo_text: "protected-" + id, protection_enabled: true, locked: true, protection_label: "protected-" + id }
  window.calls = []
  window.addEventListener("renote-offline-read", () => { if (window.protectedMemo) window.refreshed = true })
  window.fetch = async (input, init) => {
    const method = init.method ?? "GET"
    const path = new URL(input, location.href).pathname
    const search = path.endsWith("/search")
    const detail = path.endsWith("/" + id)
    if (window.creating && !window.protectedMemo && method === "GET") return Response.json({ memos: [] })
    const row = search || window.protectedMemo ? locked : original
    window.calls.push(method)
    if (window.hold === method) {
      window.hold = null
      await new Promise(resolve => { window.release = resolve })
      window.released = true
    }
    return Response.json(detail || (method === "POST" && !search) ? { memo: row } : { memos: [row] })
  }
  const transaction = IDBDatabase.prototype.transaction
  IDBDatabase.prototype.transaction = function(...args) {
    const tx = transaction.apply(this, args)
    if (window.released && tx.mode === "readwrite") {
      tx.addEventListener("complete", () => { window.committed = true })
    }
    return tx
  }
  const put = IDBObjectStore.prototype.put
  IDBObjectStore.prototype.put = function(...args) {
    if (window.protectedMemo && args[0].record?.id === id && args[0].record.memo_text) window.stalePut = true
    if (window.quota && args[0].memoInvalidations) {
      window.failures++
      throw new DOMException("quota", "QuotaExceededError")
    }
    return put.apply(this, args)
  }
}

export async function serveMemoTabs() {
  const mocks = {
    "next/link": "export default function Link({children}){return children}",
    "next/navigation": "export const useRouter=()=>({}), useParams=()=>({id:location.search.slice(1)}), usePathname=()=>location.pathname, useSearchParams=()=>new URLSearchParams()",
    "@/lib/supabase/client": "export const createSupabaseBrowserClient=()=>({auth:{getSession:async()=>({data:{session:{user:{id:'owner'},access_token:'fixture'}}}),onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})}})",
  }
  const bundle = await build({
    bundle: true, write: false, jsx: "automatic", define: { "process.env.NODE_ENV": '"production"', "process.env.NEXT_PUBLIC_WORKERS_API_URL": '"https://api.example"', "process.env": "{}" },
    stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
      import { createRoot } from "react-dom/client"
      import List from "./src/app/memos/page"
      import Detail from "./src/app/memos/[id]/page"
      import { ConfirmDialogProvider } from "./src/components/common/ConfirmDialogProvider"
      import { fetchQuickMemoPage } from "./src/lib/api/memos"
      import { readCachedResponse } from "./src/lib/pwa/offline-views"
      import { openDb, listOutbox } from "./src/lib/pwa/outbox"
      ;(${installApi.toString()})()
      const root = createRoot(document.getElementById("app"))
      window.mount = detail => root.render(<ConfirmDialogProvider>{detail ? <Detail/> : <List/>}</ConfirmDialogProvider>)
      window.lock = () => fetchQuickMemoPage("owner", "protected", null, new AbortController().signal)
      window.inspectCache = async () => {
        const db = await openDb()
        const rows = await new Promise((resolve, reject) => {
          const r = db.transaction("snapshots").objectStore("snapshots").getAll()
          r.onsuccess = () => resolve(r.result)
          r.onerror = () => reject(r.error)
        })
        db.close()
        return JSON.stringify([rows, await listOutbox("owner"), await readCachedResponse("owner", "/api/v1/memos?scope=quick", "private")])
      }
    ` },
    plugins: [{ name: "fixture", setup(b) {
      b.onResolve({ filter: /.*/ }, a => Object.hasOwn(mocks, a.path) ? { path: a.path, namespace: "fixture" } : undefined)
      b.onLoad({ filter: /.*/, namespace: "fixture" }, a => ({ contents: mocks[a.path], resolveDir: process.cwd() }))
    } }],
  })
  return (_req, res, path) => {
    if (path === "/memo.js") {
      res.setHeader("Content-Type", "application/javascript")
      return res.end(bundle.outputFiles[0].contents)
    }
    res.setHeader("Content-Type", "text/html; charset=utf-8")
    res.end('<meta name="viewport" content="width=device-width"><div id="app"></div><script src="/memo.js"></script>')
  }
}

export async function checkMemoRaces() {
  const wait = async (ready, label) => {
    const until = Date.now() + 4500
    while (!ready()) {
      if (Date.now() > until) throw new Error(label)
      await new Promise(resolve => setTimeout(resolve, 25))
    }
  }
  const failures = []
  for (const [index, scenario] of ["POST", "PATCH", "GET", "open", "quota"].entries()) {
    const id = String(910 + index)
    const open = () => window.open("/memo?" + id, "_blank", "width=375,height=812")
    const a = open(), b = open()
    try {
      await wait(() => a.mount && b.lock, "load tabs")
      const body = () => a.document.body.innerText
      const editor = () => a.document.querySelector("textarea")
      const detail = !["POST", "quota"].includes(scenario)
      if (scenario === "GET") a.hold = "GET"
      a.creating = scenario === "POST"
      a.mount(detail)
      if (a.creating) await wait(() => body().includes("まだメモはありません"), "load empty list")
      else if (scenario !== "GET") await wait(() => body().includes("private-" + id) || editor()?.value === "private-" + id, "load old body")
      if (scenario === "quota") {
        a.hold = "GET"
        a.dispatchEvent(new a.Event("renote-outbox-flushed"))
        b.failures = 0
        b.quota = true
      }
      if (scenario === "POST" || scenario === "PATCH") {
        a.hold = scenario
        const input = editor()
        Object.getOwnPropertyDescriptor(a.HTMLTextAreaElement.prototype, "value").set.call(input, "edited-" + id)
        input.dispatchEvent(new a.Event("input", { bubbles: true }))
        const save = scenario === "POST" ? "保存する" : "保存"
        const button = () => [...a.document.querySelectorAll("button")].find(el => el.textContent.trim() === save)
        await wait(() => button() && !button().disabled, "enable save")
        button().click()
      }
      if (scenario !== "open") await wait(() => a.release, "hold response")
      a.protectedMemo = true
      await b.lock()
      if (b.quota && b.failures < 2) throw new Error("guard persistence did not fail twice")
      b.quota = false
      await new Promise(resolve => setTimeout(resolve, 100))
      if (a.release) {
        a.release()
        await wait(() => a.committed, "process delayed response")
      }
      if (scenario === "quota") await wait(() => a.refreshed, "finish the held list")
      else await wait(() => body().includes("protected-" + id), "refresh protection")
      if (a.stalePut || [await a.inspectCache(), await b.inspectCache()].some(text => text.includes("private-" + id))) {
        throw new Error("old body in cache")
      }
      if (body().includes("private-" + id) || editor()?.value || body().includes("保存できません")) throw new Error("stale editor or save failed")
      if (["POST", "PATCH"].includes(scenario) && a.calls.filter(m => m === scenario).length !== 1) throw new Error("duplicate write")
      if (a.calls.length > 5) throw new Error("unexpected refresh loop")
    } catch (error) {
      failures.push(scenario + ": " + error.message)
    } finally { a.close(); b.close() }
  }
  if (failures.length) throw new Error(failures.join(", "))
}
