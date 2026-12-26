import { readFile } from "node:fs/promises"
import assert from "node:assert/strict"
import { after, before, describe, it } from "node:test"
import {
  canKeepListOnFailure,
  runListMutation,
} from "./owned-load.ts"
import {
  clearListSnapshots,
  enqueueOutbox,
  listOutbox,
} from "./outbox.ts"

// Minimal fake IndexedDB covering BOTH stores, so the sign-out cleanup can
// be proven to delete only the snapshots store while outbox rows survive.
class FakeRequest {
  onsuccess: (() => void) | null = null
  onerror: (() => void) | null = null
  result: unknown = null
}

function request<T>(run: () => T): FakeRequest {
  const req = new FakeRequest()
  queueMicrotask(() => {
    req.result = run()
    req.onsuccess?.()
  })
  return req
}

class FakeStore {
  tx: FakeTransaction
  name: string
  constructor(tx: FakeTransaction, name: string) {
    this.tx = tx
    this.name = name
  }
  private rows() {
    return this.tx.db.stores[this.name]
  }
  add(row: Record<string, unknown>) {
    return request(() => {
      const id = ++this.tx.db.nextOutboxId
      const stored = { ...row, id }
      this.rows().set(id, stored)
      return id
    })
  }
  put(row: { key: string }) {
    return request(() => {
      this.rows().set(row.key, row)
      return row.key
    })
  }
  clear() {
    return request(() => {
      this.rows().clear()
      return undefined
    })
  }
  index() {
    const rows = this.rows()
    return {
      getAll(userId: string) {
        return request(() =>
          [...rows.values()].filter(
            (row: { userId?: string }) => row.userId === userId,
          ),
        )
      },
    }
  }
}

class FakeTransaction {
  oncomplete: (() => void) | null = null
  onerror: (() => void) | null = null
  onabort: (() => void) | null = null
  error: unknown = new Error("tx failed")
  db: FakeDb
  constructor(db: FakeDb) {
    this.db = db
    // Requests resolve on microtasks, so a macrotask commits after them.
    setTimeout(() => this.oncomplete?.(), 0)
  }
  objectStore(name: string) {
    return new FakeStore(this, name)
  }
}

class FakeDb {
  stores: Record<string, Map<unknown, Record<string, unknown>>> = {
    outbox: new Map(),
    snapshots: new Map(),
  }
  nextOutboxId = 0
  transaction() {
    return new FakeTransaction(this)
  }
  close() {}
}

const db = new FakeDb()

before(() => {
  ;(globalThis as Record<string, unknown>).indexedDB = {
    open: () => request(() => db),
  }
})

after(() => {
  delete (globalThis as Record<string, unknown>).indexedDB
})

before(() => {
  db.stores.outbox.clear()
  db.stores.snapshots.clear()
  db.nextOutboxId = 0
})

describe("canKeepListOnFailure", () => {
  it("keeps the displayed list when the failed load is for the same owner", () => {
    assert.equal(canKeepListOnFailure("user-a", "user-a"), true)
    assert.equal(canKeepListOnFailure(null, null), true)
  })

  it("clears the list when the failed load is for a different owner or sign-out", () => {
    assert.equal(canKeepListOnFailure("user-a", "user-b"), false)
    assert.equal(canKeepListOnFailure("user-a", null), false)
    assert.equal(canKeepListOnFailure(null, "user-b"), false)
  })
})

// Regression for the review scenario: A creates, the session switches to B
// without remounting, B's load fails, then B creates — A's rows must never
// survive into B's list. Mirrors the page's wiring: a state version bumps
// on every committed mutation and on every load outcome, so an apply whose
// owner check resolved before the switch is discarded by generation.
describe("failed load across an account switch", () => {
  it("drops the previous owner's rows before the new owner's mutations apply", async () => {
    let sessionOwner: string | null = "user-a"
    let list: { id: string }[] = []
    const state = { owner: null as string | null, version: 0 }

    const commit = (mutate: (items: { id: string }[]) => { id: string }[]) => {
      state.version += 1
      const generation = state.version
      return runListMutation(mutate, {
        owner: state.owner,
        readOwner: () => Promise.resolve(sessionOwner),
        isCurrent: () => state.version === generation,
        readMemory: () => list,
        apply: (items) => {
          list = items
        },
        persist: (_owner, _mutate, seed) => Promise.resolve(seed),
      })
    }

    const failLoad = (owner: string | null) => {
      state.version += 1
      if (!canKeepListOnFailure(state.owner, owner)) list = []
      state.owner = owner
    }

    // A's initial load fails → provenance pinned to A, empty list kept.
    failLoad("user-a")

    // A's create succeeds and applies to A's list.
    await commit((items) => [{ id: "a1" }, ...items])
    assert.deepEqual(
      list.map((item) => item.id),
      ["a1"],
    )

    // The session switches to B without remounting; B's load fails and the
    // bump + clear discards A's list and any pending A-side apply.
    sessionOwner = "user-b"
    failLoad("user-b")
    assert.deepEqual(list, [])

    // B's create applies to an empty list — A's memo does not resurface.
    await commit((items) => [{ id: "b1" }, ...items])
    await Promise.resolve()
    assert.deepEqual(
      list.map((item) => item.id),
      ["b1"],
    )
  })
})

describe("snapshot lifetime", () => {
  it("retains snapshots and pending writes across startup", async () => {
    const source = await readFile(new URL("../../components/pwa/PwaProvider.tsx", import.meta.url), "utf8")
    assert.doesNotMatch(source, /clearListSnapshots|clearOutboxForUser|deleteDatabase/)
  })

  it("deletes every user's view snapshot while preserving the unsent outbox", async () => {
    db.stores.snapshots.set("user-a:memos", {
      key: "user-a:memos",
      userId: "user-a",
      items: [{ id: "a1" }],
      version: 3,
      savedAt: 1,
    })
    db.stores.snapshots.set("user-b:memos", {
      key: "user-b:memos",
      userId: "user-b",
      items: [{ id: "b1" }],
      version: 1,
      savedAt: 2,
    })
    await enqueueOutbox("user-a", {
      method: "POST",
      path: "/api/v1/memos",
      body: "{}",
      idempotencyKey: "k1",
    })
    await enqueueOutbox("user-b", {
      method: "POST",
      path: "/api/v1/tasks",
      body: "{}",
      idempotencyKey: "k2",
    })

    await clearListSnapshots()

    assert.equal(db.stores.snapshots.size, 0)
    assert.equal((await listOutbox("user-a")).length, 1)
    assert.equal((await listOutbox("user-b")).length, 1)
  })
})
