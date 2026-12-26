import assert from "node:assert/strict"
import { test } from "node:test"
import { build, stop } from "esbuild"
import { Window } from "happy-dom"
import { fileURLToPath } from "node:url"
import { enableLock, readLock } from "./store.ts"

test("the sign-out flow clears local locks, including the offline recovery path", async t => {
  const win = new Window()
  t.after(() => { stop(); win.happyDOM.close() })
  Object.assign(globalThis, { window: { localStorage: win.localStorage, sessionStorage: win.sessionStorage, location: { replace() {} }, dispatchEvent() {} }, Event: win.Event })
  const mocks = {
    "@/lib/api/client": "export const readFreshBrowserSessionUserId = async () => window.owner",
    "@/lib/pwa/offline-views": "export const stopOfflineWrites = () => {}",
    "@/lib/pwa/outbox": "export const clearListSnapshots = () => {}, clearOutboxForUser = () => {}",
    "@/lib/pwa/outbox-sync": "export const abortOutboxFlush = () => {}",
    "@/lib/supabase/client": "export const createSupabaseBrowserClient = () => ({auth:{signOut:async()=>{}}})",
    "@/lib/projects/deleted-projects": "export const clearDeletedProjects = () => {}",
    "@/lib/projects/created-projects": "export const clearCreatedProjects = () => {}",
    "@/lib/documents/unsaved-draft": "export const clearAllDocumentDrafts = () => {}",
  }
  const { outputFiles } = await build({
    absWorkingDir: fileURLToPath(new URL("../../../../", import.meta.url)),
    entryPoints: ["src/lib/auth/sign-out-client.ts"], platform: "node", bundle: true, format: "esm", write: false,
    plugins: [{ name: "isolate-sign-out", setup(b) {
      b.onResolve({ filter: /.*/ }, a => Object.hasOwn(mocks, a.path) ? { path: a.path, namespace: "fixture" } : undefined)
      b.onLoad({ filter: /.*/, namespace: "fixture" }, a => ({ contents: mocks[a.path as keyof typeof mocks] }))
    } }],
  })
  const { signOutAndRedirect } = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"))
  const storage = win.localStorage
  await enableLock("first", "5691")
  await enableLock("second", "4578")
  storage.setItem("renote:search-history:v1:first", "[]")
  window.owner = "first"
  t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 204 }))
  await signOutAndRedirect("/")
  assert.equal(storage.getItem("renote:search-history:v1:first"), null)
  assert.equal(readLock("first"), null)
  assert.ok(readLock("second"))
  window.owner = null
  t.mock.method(globalThis, "fetch", async () => { throw new Error("offline") })
  await signOutAndRedirect("/", { redirectOnFailure: true })
  assert.equal(readLock("second"), null)
})
