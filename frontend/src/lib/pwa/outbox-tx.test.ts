import assert from "node:assert/strict"
import { after, before, describe, it } from "node:test"
import { enqueueOutbox } from "./outbox.ts"

// Minimal fake IndexedDB: drives request.onsuccess then either commits or
// aborts the transaction, so tests can cover the oncomplete/onabort contract.
class FakeRequest {
  onsuccess: (() => void) | null = null
  onerror: (() => void) | null = null
  result: unknown = null
}

class FakeStore {
  tx: FakeTransaction
  constructor(tx: FakeTransaction) {
    this.tx = tx
  }
  add() {
    const request = new FakeRequest()
    queueMicrotask(() => {
      if (this.tx.behavior === "abort") {
        this.tx.aborted = true
        this.tx.onabort?.()
        return
      }
      request.result = 7
      request.onsuccess?.()
      queueMicrotask(() => this.tx.oncomplete?.())
    })
    return request
  }
}

class FakeTransaction {
  oncomplete: (() => void) | null = null
  onerror: (() => void) | null = null
  onabort: (() => void) | null = null
  error: unknown = new Error("tx aborted")
  aborted = false
  behavior: "commit" | "abort"
  constructor(behavior: "commit" | "abort") {
    this.behavior = behavior
  }
  objectStore() {
    return new FakeStore(this)
  }
}

class FakeDb {
  behavior: "commit" | "abort" = "commit"
  lastTransaction: FakeTransaction | null = null
  transaction() {
    this.lastTransaction = new FakeTransaction(this.behavior)
    return this.lastTransaction
  }
  close() {}
}

const db = new FakeDb()

before(() => {
  ;(globalThis as Record<string, unknown>).indexedDB = {
    open: () => {
      const request = new FakeRequest()
      queueMicrotask(() => {
        request.result = db
        request.onsuccess?.()
      })
      return request
    },
  }
})

after(() => {
  delete (globalThis as Record<string, unknown>).indexedDB
})

const entry = { method: "POST", path: "/api/v1/memos", body: "{}", idempotencyKey: "k1" }

describe("outbox transaction commit", () => {
  it("resolves only after the transaction completes", async () => {
    db.behavior = "commit"
    await enqueueOutbox("u1", entry)
    assert.equal(db.lastTransaction?.aborted, false)
  })

  it("rejects when the transaction aborts after a successful request", async () => {
    db.behavior = "abort"
    await assert.rejects(enqueueOutbox("u1", entry), /aborted/)
  })
})
