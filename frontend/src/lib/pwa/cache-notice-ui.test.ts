import "fake-indexeddb/auto"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import { enqueueOutbox, listOutbox } from "./outbox.ts"
import { fileURLToPath } from "node:url"
import { build, stop } from "esbuild"
import { Window } from "happy-dom"

async function cacheFixture(t: TestContext) {
  const frontend = fileURLToPath(new URL("../../../", import.meta.url))
  const req = createRequire(import.meta.url)
  const dir = mkdtempSync(join(tmpdir(), "renote-cache-notice-"))
  const outfile = join(dir, "notice.cjs")
  const win = new Window({ url: "https://app.example/memos", width: 375 })
  t.after(() => { stop(); win.happyDOM.close(); rmSync(dir, { recursive: true, force: true }) })
  for (const key of ["document", "navigator", "HTMLElement", "Node", "Event", "CustomEvent"]) {
    Object.defineProperty(globalThis, key, { value: win[key], configurable: true })
  }
  Object.assign(globalThis, { window: win, IS_REACT_ACT_ENVIRONMENT: true })

  const mocks = {
    "@heroui/react/drawer": "export const Drawer = () => null",
    "next/navigation": "export const usePathname = () => window.location.pathname",
    "@/lib/api/api-routing": "export const resolveConfiguredApiBaseUrl = () => window.location.origin",
    "@/lib/supabase/client": `
      export const createSupabaseBrowserClient = () => ({ auth: {
        getSession: async () => ({ data: { session: { user: { id: 'sample' } } } }),
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } })
      } })
    `,
  }
  await build({
    absWorkingDir: frontend, outfile, platform: "node", jsx: "automatic", bundle: true,
    stdin: { resolveDir: frontend, loader: "tsx", contents: `
      import { OutboxStatusBar } from "./src/components/common/OutboxStatusBar"
      import { createRoot } from "react-dom/client"
      export { act } from "react"
      export { apiFetchForOwner } from "./src/lib/api/client"
      export { flushUserOutbox } from "./src/lib/pwa/outbox-sync"
      export const root = createRoot(document.body.appendChild(document.createElement("div")))
      export const render = () => root.render(<OutboxStatusBar placement="inline" />)
    ` },
    plugins: [{ name: "fixture", setup(b) {
      b.onResolve({ filter: /^(?:react|react-dom)(?:\/.*)?$/ }, a => ({ path: req.resolve(a.path), external: true }))
      b.onResolve({ filter: /.*/ }, a => Object.hasOwn(mocks, a.path) ? { path: a.path, namespace: "mock" } : undefined)
      b.onLoad({ filter: /.*/, namespace: "mock" }, a => ({ contents: mocks[a.path], loader: "tsx" }))
    } }],
  })
  const ui = req(outfile)
  t.after(async () => { await ui.act(() => ui.root.unmount()) })
  return { win, ...ui }
}

test("retry sends the same journal body and Idempotency-Key after a lost response", async t => {
  const { flushUserOutbox } = await cacheFixture(t)
  const path = "/api/v1/journal_entries"
  const body = JSON.stringify({ journal_entry: { body: "Draft", entry_date: "2026-01-02" } })
  const idempotencyKey = crypto.randomUUID()
  await enqueueOutbox("sample", { method: "POST", path, body, idempotencyKey })
  const attempts: unknown[] = []
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    attempts.push([new URL(url).pathname, init.method, init.body, new Headers(init.headers).get("Idempotency-Key")])
    if (attempts.length === 1) throw new TypeError("Failed to fetch")
    return Response.json({ journal_entry: { id: "7", body: "Draft" } }, { status: 201 })
  })
  await flushUserOutbox()
  assert.equal(attempts.length, 1)
  assert.equal((await listOutbox("sample"))[0].idempotencyKey, idempotencyKey)
  await flushUserOutbox()
  assert.deepEqual(await listOutbox("sample"), [])
  const expected = [path, "POST", body, idempotencyKey]
  assert.deepEqual(attempts, [expected, expected])
})

test("a cached view notice clears on reconnect or a successful refresh without navigation", async t => {
  const { win, act, render, apiFetchForOwner } = await cacheFixture(t)
  let connected = true
  t.mock.method(globalThis, "fetch", async () => {
    if (!connected) throw new TypeError("Failed to fetch")
    return Response.json({ memos: [{ id: "1", memo_text: "Example" }] })
  })
  const read = (path = "/api/v1/memos", networkOnly = false) =>
    act(async () => { await apiFetchForOwner(path, "sample", undefined, networkOnly) })
  const banner = () => win.document.querySelector('[role="status"]')?.textContent ?? ""
  await act(render)
  await read()
  connected = false
  await read()
  assert.match(banner(), /最後に読み込んだ内容/)
  connected = true
  await read("/api/v1/tasks")
  await read("/api/v1/memos", true)
  assert.match(banner(), /最後に読み込んだ内容/)
  await read()
  assert.equal(banner(), "")

  connected = false
  await read()
  assert.match(banner(), /最後に読み込んだ内容/)
  connected = true
  await act(async () => { win.dispatchEvent(new win.Event("online")) })
  assert.equal(banner(), "")
})
