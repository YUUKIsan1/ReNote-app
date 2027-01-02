import "fake-indexeddb/auto"
import assert from "node:assert/strict"
import { enqueueOutbox, listOutbox } from "../../pwa/outbox.ts"
import { readCachedResponse, remember } from "../../pwa/offline-views.ts"
import { test } from "node:test"
import { build, stop } from "esbuild"
import { Window } from "happy-dom"
import { fileURLToPath } from "node:url"
import { emptyTaskCreateDraft, readTaskCreateDraft, writeTaskCreateDraft } from "../../tasks/create-draft.ts"
import { enableLock, readLock } from "./store.ts"

test("the sign-out flow clears local locks and the task draft, including the offline recovery path", async t => {
  const win = new Window()
  t.after(() => { stop(); win.happyDOM.close() })
  Object.assign(globalThis, { window: { localStorage: win.localStorage, sessionStorage: win.sessionStorage, location: { replace() {} }, dispatchEvent() {} }, Event: win.Event })
  const mocks = {
    "@/lib/api/client": "export const readFreshBrowserSessionUserId = async () => window.owner",
    "@/lib/pwa/offline-views": "export const stopOfflineWrites = () => {}",
    "@/lib/pwa/outbox-sync": "export const abortOutboxFlush = () => {}",
    "@/lib/supabase/client": "export const createSupabaseBrowserClient = () => ({auth:{signOut:async()=>{}}})",
    "@/lib/projects/deleted-projects": "export const clearDeletedProjects = () => {}",
    "@/lib/projects/created-projects": "export const clearCreatedProjects = () => {}",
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
  // The other tab shares localStorage but has its own sessionStorage.
  // It is away from the app and misses all auth and storage events.
  const other = new Window()
  t.after(() => other.happyDOM.close())
  const draft = { ...emptyTaskCreateDraft("12"), title: "作業", sourceMemoText: "説明", checklist: ["確認"] }
  const saveInOtherTab = () => writeTaskCreateDraft(draft, "first", other.sessionStorage)
  const resumeInOtherTab = () => readTaskCreateDraft("first", other.sessionStorage)
  const storage = win.localStorage
  const epochKey = "renote.task.create-draft.epoch"
  saveInOtherTab()
  assert.deepEqual(resumeInOtherTab(), draft)
  await enableLock("first", "5691")
  await enableLock("second", "4578")
  storage.setItem("renote:search-history:v1:first", "[]")
  const draftKey = "renote.task.create-draft"
  win.sessionStorage.setItem(draftKey, JSON.stringify({ ownerId: "first", title: "作業" }))
  win.sessionStorage.setItem("unrelated", "keep")
  const path = "/api/v1/documents/7"
  for (const owner of ["first", "second"]) {
    await remember(owner, path, { document: { id: "7", title: owner, body: owner, updated_at: "v1" } })
    await enqueueOutbox(owner, { path: "/api/v1/memos", method: "POST", body: "{}", idempotencyKey: crypto.randomUUID() })
    assert.ok(await readCachedResponse(owner, path))
    assert.equal((await listOutbox(owner)).length, 1)
  }
  const pending = await listOutbox("second")
  const cached = await readCachedResponse("second", path)
  const documentKey = "renote:doc-draft:7"
  storage.setItem(documentKey, "saved")
  win.sessionStorage.setItem(documentKey, "legacy")
  window.owner = "first"
  t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 204 }))
  await signOutAndRedirect("/")
  assert.deepEqual(await listOutbox("first"), [])
  assert.equal(await readCachedResponse("first", path), undefined)
  assert.deepEqual(await listOutbox("second"), pending)
  assert.deepEqual(await readCachedResponse("second", path), cached)
  assert.equal(storage.getItem(documentKey), null)
  assert.equal(win.sessionStorage.getItem(documentKey), null)
  assert.equal(storage.getItem("renote:search-history:v1:first"), null)
  assert.equal(win.sessionStorage.getItem(draftKey), null)
  assert.equal(win.sessionStorage.getItem("unrelated"), "keep")
  const epoch = storage.getItem(epochKey)
  assert.ok(epoch)
  assert.doesNotMatch(epoch, /first|作業|説明|確認/)
  assert.equal(resumeInOtherTab(), null)
  saveInOtherTab()
  assert.deepEqual(resumeInOtherTab(), draft)
  assert.equal(readLock("first"), null)
  assert.ok(readLock("second"))
  window.owner = null
  t.mock.method(globalThis, "fetch", async () => { throw new Error("offline") })
  win.sessionStorage.setItem(draftKey, "legacy")
  await assert.rejects(signOutAndRedirect("/"), /offline/)
  assert.deepEqual(await readCachedResponse("second", path), cached)
  assert.deepEqual(await listOutbox("second"), pending)
  assert.equal(win.sessionStorage.getItem(draftKey), "legacy")
  assert.equal(storage.getItem(epochKey), epoch)
  assert.deepEqual(resumeInOtherTab(), draft)
  await signOutAndRedirect("/login?withdrawn=1", { redirectOnFailure: true })
  assert.equal(await readCachedResponse("second", path), undefined)
  assert.deepEqual(await listOutbox("second"), pending)
  assert.notEqual(storage.getItem(epochKey), epoch)
  assert.equal(resumeInOtherTab(), null)
  assert.equal(win.sessionStorage.getItem(draftKey), null)
  assert.equal(readLock("second"), null)
})
