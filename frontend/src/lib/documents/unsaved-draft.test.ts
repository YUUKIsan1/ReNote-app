import assert from "node:assert/strict"
import test from "node:test"
import {
  clearAllDocumentDrafts, DOCUMENT_DRAFT_TTL, DOCUMENT_DRAFT_LIMIT, readOwnedDraftRecord, migrateOwnedDraft,
  readOwnedDraft,
  writeOwnedDraft,
  type DraftStorage,
} from "./unsaved-draft.ts"

function memoryStorage(): DraftStorage & { map: Map<string, string> } {
  const map = new Map<string, string>()
  return {
    map,
    get length() {
      return map.size
    },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  }
}

test("restores a draft only for the same owner", () => {
  const s = memoryStorage()
  writeOwnedDraft(s, "renote:doc-draft:new", "user-a", { title: "A secret" })
  assert.deepEqual(readOwnedDraft(s, "renote:doc-draft:new", "user-a"), { title: "A secret" })
  assert.equal(readOwnedDraft(s, "renote:doc-draft:new", "user-b"), null)
  assert.equal(s.map.has("renote:doc-draft:new"), false)
})

test("does not persist or restore without a known owner", () => {
  const s = memoryStorage()
  writeOwnedDraft(s, "renote:doc-draft:new", null, { title: "x" })
  assert.equal(s.map.size, 0)
  writeOwnedDraft(s, "renote:doc-draft:new", "user-a", { title: "x" })
  assert.equal(readOwnedDraft(s, "renote:doc-draft:new", null), null)
})

test("ignores legacy unowned drafts", () => {
  const s = memoryStorage()
  s.setItem("renote:doc-draft:new", JSON.stringify({ title: "legacy" }))
  assert.equal(readOwnedDraft(s, "renote:doc-draft:new", "user-a"), null)
  assert.equal(s.map.size, 0)
})

test("sign-out cleanup removes every document draft only", () => {
  const s = memoryStorage()
  writeOwnedDraft(s, "renote:doc-draft:new", "user-a", { title: "n" })
  writeOwnedDraft(s, "renote:doc-draft:doc-1", "user-a", { title: "e" })
  s.setItem("other", "keep")
  clearAllDocumentDrafts(s)
  assert.deepEqual([...s.map.keys()], ["other"])
})

test("durable drafts retain the precise original version and expire after 30 days", () => {
  const s = memoryStorage(), key = "renote:doc-draft:1", now = Date.now()
  const value = { excerpt: "書きかけ", baseUpdatedAt: "2026-11-29T01:02:03.123456Z" }
  writeOwnedDraft(s, key, "user-a", value, now)
  assert.deepEqual(readOwnedDraftRecord(s, key, "user-a", now + DOCUMENT_DRAFT_TTL), { value, savedAt: now })
  assert.equal(readOwnedDraftRecord(s, key, "user-a", now + DOCUMENT_DRAFT_TTL + 1), null)
  assert.equal(s.length, 0)
})
test("evicts oldest backups within namespace, never unrelated browser state", () => {
  const s = memoryStorage(), now = Date.now()
  s.setItem("unrelated", "keep")
  for (let i = 0; i < 35; i++) writeOwnedDraft(s, `renote:doc-draft:${i}`, "a", { title: String(i) }, now + i)
  assert.equal(s.length, DOCUMENT_DRAFT_LIMIT + 1)
  assert.equal(s.getItem("renote:doc-draft:0"), null)
  assert.equal(s.getItem("unrelated"), "keep")
  assert.throws(() => writeOwnedDraft(s, "renote:doc-draft:huge", "a", "x".repeat(3 * 1024 * 1024)))
})
test("migrates only owned legacy session backups and keeps a newer durable backup", () => {
  const old = memoryStorage(), durable = memoryStorage(), key = "renote:doc-draft:new"
  old.setItem(key, JSON.stringify({ ownerId: "a", value: { title: "old" } }))
  migrateOwnedDraft(old, durable, key, "a")
  assert.deepEqual(readOwnedDraft(durable, key, "a"), { title: "old" })
  assert.equal(old.length, 0)
  old.setItem(key, JSON.stringify({ ownerId: "b", value: { title: "foreign" } }))
  migrateOwnedDraft(old, durable, key, "a")
  assert.deepEqual(readOwnedDraft(durable, key, "a"), { title: "old" })
  assert.equal(old.length, 0)
})
