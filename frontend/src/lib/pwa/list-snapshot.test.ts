import assert from "node:assert/strict"
import { after, before, describe, it } from "node:test"
import {
  compareAndSwapListSnapshot,
  mutateListSnapshot,
  persistListMutation,
  readListSnapshot,
  readListSnapshotEntry,
} from "./outbox.ts"

// Minimal fake IndexedDB for the snapshots store: backs get/put with a Map
// and commits every transaction on the next macrotask, which is enough to
// exercise the version-checked conditional puts below.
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
  constructor(tx: FakeTransaction) {
    this.tx = tx
  }
  get(key: string) {
    this.tx.db.beforeGet?.()
    return request(() => this.tx.db.rows.get(key))
  }
  put(row: { key: string }) {
    return request(() => {
      this.tx.db.rows.set(row.key, row)
    })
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
    // All request work is queued on microtasks, so a macrotask commits after
    // every get/put issued by the mutator has run.
    setTimeout(() => this.oncomplete?.(), 0)
  }
  objectStore() {
    return new FakeStore(this)
  }
}

class FakeDb {
  rows = new Map<string, { key: string }>()
  beforeGet: (() => void) | null = null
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

const SNAPSHOT_KEY = "user-a:memos"

function seed(items: { id: string }[], version: number) {
  db.rows.set(SNAPSHOT_KEY, { key: SNAPSHOT_KEY, userId: "user-a", items, version, savedAt: 0 })
}

before(() => db.rows.clear())

describe("compareAndSwapListSnapshot", () => {
  it("writes the first snapshot against base 0", async () => {
    db.rows.clear()
    const result = await compareAndSwapListSnapshot("user-a", "memos", [{ id: "m1" }], 0)
    assert.equal(result.status, "applied")
    assert.deepEqual(await readListSnapshot("user-a", "memos"), [{ id: "m1" }])
    assert.equal((await readListSnapshotEntry("user-a", "memos"))?.version, 1)
  })

  it("replaces the snapshot when the stored revision still matches the base", async () => {
    db.rows.clear()
    seed([{ id: "old" }], 3)
    const result = await compareAndSwapListSnapshot("user-a", "memos", [{ id: "new" }], 3)
    assert.equal(result.status, "applied")
    assert.deepEqual(await readListSnapshot("user-a", "memos"), [{ id: "new" }])
    assert.equal((await readListSnapshotEntry("user-a", "memos"))?.version, 4)
  })

  // Review case 1: a GET that fetched pre-delete data must not resurrect it.
  // Tab2's fetch captured base V; tab1's delete committed meanwhile, so the
  // CAS fails and the shared snapshot keeps the deleted state.
  it("rejects a full list fetched before another tab's mutation", async () => {
    db.rows.clear()
    // Tab1 loads online first: [X, Y] at v1.
    await compareAndSwapListSnapshot("user-a", "memos", [{ id: "x" }, { id: "y" }], 0)
    // Tab2 starts its own fetch — its base is the revision it read at start.
    const tab2Base = (await readListSnapshotEntry("user-a", "memos"))?.version ?? 0
    // Tab1 deletes X while tab2's fetch is still in flight.
    const del = await mutateListSnapshot("user-a", "memos", (items) =>
      items.filter((item) => item.id !== "x"),
    )
    assert.equal(del.status, "applied")
    // Tab2's stale GET arrives carrying pre-delete data.
    const cas = await compareAndSwapListSnapshot(
      "user-a",
      "memos",
      [{ id: "x" }, { id: "y" }],
      tab2Base,
    )
    assert.equal(cas.status, "conflict")
    assert.deepEqual(await readListSnapshot("user-a", "memos"), [{ id: "y" }])
  })

  it("returns the current contents on conflict so the caller can adopt them", async () => {
    db.rows.clear()
    seed([{ id: "shared" }], 7)
    const result = await compareAndSwapListSnapshot("user-a", "memos", [{ id: "stale" }], 2)
    assert.deepEqual(result, { status: "conflict", items: [{ id: "shared" }], version: 7 })
  })

  it("rejects a write whose base was cleared since the read", async () => {
    db.rows.clear()
    seed([{ id: "gone" }], 4)
    const base = (await readListSnapshotEntry("user-a", "memos"))?.version ?? 0
    db.rows.delete(SNAPSHOT_KEY)
    const result = await compareAndSwapListSnapshot("user-a", "memos", [{ id: "stale" }], base)
    assert.deepEqual(result, { status: "conflict", items: [], version: 0 })
    assert.equal(await readListSnapshot("user-a", "memos"), null)
  })
})

describe("mutateListSnapshot", () => {
  it("applies the diff to the latest row and returns the committed array", async () => {
    db.rows.clear()
    seed([{ id: "x" }], 1)
    const result = await mutateListSnapshot("user-a", "memos", (items) => [
      { id: "m2" },
      ...items,
    ])
    assert.deepEqual(result, { status: "applied", items: [{ id: "m2" }, { id: "x" }], version: 2 })
    assert.deepEqual(await readListSnapshot("user-a", "memos"), [{ id: "m2" }, { id: "x" }])
  })

  it("reports missing when there is no snapshot yet", async () => {
    db.rows.clear()
    const result = await mutateListSnapshot("user-a", "memos", (items) => items)
    assert.equal(result.status, "missing")
  })

  // Review case 2: two tabs both showing [X, Y] delete different rows.
  // Tab2's local copy is stale ([X, Y] with X already gone), but its diff is
  // applied to the LATEST shared list, so X is never written back.
  it("serializes deletes from two tabs on the shared list", async () => {
    db.rows.clear()
    seed([{ id: "x" }, { id: "y" }], 5)
    // Tab1 deletes X.
    await mutateListSnapshot("user-a", "memos", (items) => items.filter((i) => i.id !== "x"))
    // Tab2 deletes Y — its page still shows [X, Y], but the mutation diffs
    // the persisted [Y], not its stale copy.
    const result = await mutateListSnapshot("user-a", "memos", (items) =>
      items.filter((i) => i.id !== "y"),
    )
    assert.deepEqual(result, { status: "applied", items: [], version: 7 })
    assert.deepEqual(await readListSnapshot("user-a", "memos"), [])
  })
})

describe("persistListMutation", () => {
  it("seeds the first snapshot row when none exists", async () => {
    db.rows.clear()
    const result = await persistListMutation(
      "user-a",
      "memos",
      (items) => [{ id: "y" }, ...items],
      [{ id: "y" }, { id: "x" }],
    )
    assert.deepEqual(result, [{ id: "y" }, { id: "x" }])
    assert.deepEqual(await readListSnapshot("user-a", "memos"), [{ id: "y" }, { id: "x" }])
  })

  it("applies the diff on top of the latest row when it exists", async () => {
    db.rows.clear()
    seed([{ id: "x" }], 3)
    const result = await persistListMutation(
      "user-a",
      "memos",
      (items) => items.filter((item) => item.id !== "x"),
      [{ id: "y" }],
    )
    assert.deepEqual(result, [])
    assert.deepEqual(await readListSnapshot("user-a", "memos"), [])
  })

  // The snapshot row can appear between the "missing" read and the seed
  // CAS: instead of adopting the winner's list and dropping our mutation,
  // the diff is re-applied on top of the winning contents.
  it("merges the diff onto the winning row when creation races another tab", async () => {
    db.rows.clear()
    let gets = 0
    db.beforeGet = () => {
      gets += 1
      if (gets === 2) seed([{ id: "z" }], 1) // another tab writes between our missing read and the CAS
    }
    try {
      const result = await persistListMutation(
        "user-a",
        "memos",
        (items) => [{ id: "y" }, ...items],
        [{ id: "y" }],
      )
      assert.deepEqual(result, [{ id: "y" }, { id: "z" }])
      assert.deepEqual(await readListSnapshot("user-a", "memos"), [{ id: "y" }, { id: "z" }])
    } finally {
      db.beforeGet = null
    }
  })
})
