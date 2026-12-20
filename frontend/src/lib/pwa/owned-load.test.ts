import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  isStillCurrentOwner,
  loadOwnedList,
  resolveListSnapshot,
  runListMutation,
  tryPersistListSnapshot,
  type ListMutationDeps,
} from "./owned-load.ts"

type Item = { id: string }

const itemsA: Item[] = [{ id: "a1" }]
const itemsB: Item[] = [{ id: "b1" }]

function deps(overrides: Partial<Parameters<typeof loadOwnedList<Item>>[1]> = {}) {
  return {
    readOwner: async () => "user-a" as string | null,
    fetchForOwner: async () => itemsA,
    fetchDefault: async () => itemsA,
    isCurrent: () => true,
    ...overrides,
  }
}

describe("loadOwnedList", () => {
  it("applies the response while the owner stays the same", async () => {
    const result = await loadOwnedList(0, deps())
    assert.deepEqual(result, { status: "applied", owner: "user-a", items: itemsA, baseVersion: 0 })
  })

  it("captures the snapshot revision at fetch start for CAS persistence", async () => {
    const events: string[] = []
    const result = await loadOwnedList(
      0,
      deps({
        readBaseVersion: async () => {
          events.push("readBase")
          return 7
        },
        fetchForOwner: async () => {
          events.push("fetch")
          return itemsA
        },
      }),
    )
    assert.deepEqual(events, ["readBase", "fetch"])
    assert.deepEqual(result, { status: "applied", owner: "user-a", items: itemsA, baseVersion: 7 })
  })

  it("discards a response that arrives after an A→B account switch mid-fetch", async () => {
    let current: string | null = "user-a"
    const result = await loadOwnedList(
      0,
      deps({
        readOwner: async () => current,
        fetchForOwner: async (owner) => {
          assert.equal(owner, "user-a")
          current = "user-b"
          return itemsA
        },
      }),
    )
    assert.equal(result.status, "stale")
  })

  it("discards a response that arrives after sign-out mid-fetch", async () => {
    let current: string | null = "user-a"
    const result = await loadOwnedList(
      0,
      deps({
        readOwner: async () => current,
        fetchForOwner: async () => {
          current = null
          return itemsA
        },
      }),
    )
    assert.equal(result.status, "stale")
  })

  it("discards a response superseded by a newer local mutation", async () => {
    let version = 0
    const result = await loadOwnedList(
      0,
      deps({
        isCurrent: (start) => version === start,
        fetchForOwner: async () => {
          version += 1
          return itemsA
        },
      }),
    )
    assert.equal(result.status, "stale")
  })

  it("reports a failed load as stale when the session also switched", async () => {
    let current: string | null = "user-a"
    const result = await loadOwnedList(
      0,
      deps({
        readOwner: async () => current,
        fetchForOwner: async () => {
          current = "user-b"
          throw new Error("network down")
        },
      }),
    )
    assert.equal(result.status, "stale")
  })

  it("reports failures for the pinned owner so the caller can fall back", async () => {
    const failure = new Error("network down")
    const result = await loadOwnedList(
      0,
      deps({
        fetchForOwner: async () => {
          throw failure
        },
      }),
    )
    assert.deepEqual(result, { status: "failed", owner: "user-a", error: failure })
  })

  it("uses the owner-scoped fetch, never the default one", async () => {
    const calls: string[] = []
    await loadOwnedList(
      0,
      deps({
        fetchForOwner: async (owner) => {
          calls.push(`owner:${owner}`)
          return itemsA
        },
        fetchDefault: async () => {
          calls.push("default")
          return itemsA
        },
      }),
    )
    assert.deepEqual(calls, ["owner:user-a"])
  })

  it("falls back to the default fetch when no owner can be resolved", async () => {
    const calls: string[] = []
    const result = await loadOwnedList(
      0,
      deps({
        readOwner: async () => null,
        fetchForOwner: async () => {
          calls.push("owner")
          return itemsA
        },
        fetchDefault: async () => {
          calls.push("default")
          return itemsB
        },
      }),
    )
    assert.deepEqual(calls, ["default"])
    assert.deepEqual(result, { status: "applied", owner: null, items: itemsB, baseVersion: 0 })
  })

  it("reports offline without touching the network", async () => {
    let fetched = false
    const result = await loadOwnedList(
      0,
      deps({
        isOffline: () => true,
        fetchForOwner: async () => {
          fetched = true
          return itemsA
        },
      }),
    )
    assert.equal(fetched, false)
    assert.deepEqual(result, { status: "offline", owner: "user-a" })
  })
})

describe("resolveListSnapshot", () => {
  function snapshotDeps(overrides: Partial<Parameters<typeof resolveListSnapshot<Item>>[1]> = {}) {
    return {
      readOwner: async () => "user-a" as string | null,
      readSnapshot: async () => itemsA as Item[] | null,
      isCurrent: () => true,
      ...overrides,
    }
  }

  it("applies the snapshot while the owner stays the same", async () => {
    const result = await resolveListSnapshot("user-a", snapshotDeps())
    assert.deepEqual(result, { status: "applied", items: itemsA })
  })

  it("reports empty when there is no snapshot", async () => {
    const result = await resolveListSnapshot(
      "user-a",
      snapshotDeps({ readSnapshot: async () => null }),
    )
    assert.equal(result.status, "empty")
  })

  it("returns empty without reading anything when no owner is pinned", async () => {
    let read = false
    const result = await resolveListSnapshot(
      null,
      snapshotDeps({
        readOwner: async () => null,
        readSnapshot: async () => {
          read = true
          return itemsA
        },
      }),
    )
    assert.equal(read, false)
    assert.equal(result.status, "empty")
  })

  it("discards a snapshot read that completes after an A→B switch", async () => {
    let current: string | null = "user-a"
    const result = await resolveListSnapshot(
      "user-a",
      snapshotDeps({
        readOwner: async () => current,
        readSnapshot: async () => {
          current = "user-b"
          return itemsA
        },
      }),
    )
    assert.equal(result.status, "stale")
  })

  it("discards a snapshot read that completes after sign-out", async () => {
    let current: string | null = "user-a"
    const result = await resolveListSnapshot(
      "user-a",
      snapshotDeps({
        readOwner: async () => current,
        readSnapshot: async () => {
          current = null
          return itemsA
        },
      }),
    )
    assert.equal(result.status, "stale")
  })

  it("discards a snapshot read superseded by a newer generation", async () => {
    let current = true
    const result = await resolveListSnapshot(
      "user-a",
      snapshotDeps({
        isCurrent: () => current,
        readSnapshot: async () => {
          current = false
          return itemsA
        },
      }),
    )
    assert.equal(result.status, "stale")
  })
})

describe("isStillCurrentOwner", () => {
  it("confirms while the owner and generation are unchanged", async () => {
    const ok = await isStillCurrentOwner("user-a", {
      readOwner: async () => "user-a",
      isCurrent: () => true,
    })
    assert.equal(ok, true)
  })

  it("rejects after an A→B switch while the write was waiting", async () => {
    let current: string | null = "user-a"
    let persisted = false
    const write = tryPersistListSnapshot(
      async () => {
        current = "user-b" // session switches mid-transaction
        persisted = true
        return itemsA
      },
      () => itemsB,
    )
    await write
    assert.equal(persisted, true)
    const ok = await isStillCurrentOwner("user-a", {
      readOwner: async () => current,
      isCurrent: () => true,
    })
    assert.equal(ok, false)
  })

  it("rejects after sign-out while the write was waiting", async () => {
    let current: string | null = "user-a"
    await tryPersistListSnapshot(
      async () => {
        current = null
        return itemsA
      },
      () => itemsA,
    )
    const ok = await isStillCurrentOwner("user-a", {
      readOwner: async () => current,
      isCurrent: () => true,
    })
    assert.equal(ok, false)
  })

  it("rejects when the generation moved on even with the same owner", async () => {
    const ok = await isStillCurrentOwner("user-a", {
      readOwner: async () => "user-a",
      isCurrent: () => false,
    })
    assert.equal(ok, false)
  })
})

describe("runListMutation", () => {
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

  function mutationDeps(
    memory: { current: Item[] },
    generation: number,
    version: { current: number },
    overrides: Partial<ListMutationDeps<Item>> = {},
  ): ListMutationDeps<Item> {
    return {
      owner: "user-a",
      readOwner: async () => "user-a",
      isCurrent: () => version.current === generation,
      readMemory: () => memory.current,
      apply: (items) => {
        memory.current = items
      },
      persist: async (_owner, _mutate, seed) => seed,
      ...overrides,
    }
  }

  it("applies the diff to memory before the snapshot write settles", async () => {
    const memory = { current: [{ id: "x" }] }
    const version = { current: 1 }
    const applied = runListMutation(
      (items) => [{ id: "y" }, ...items],
      mutationDeps(memory, 1, version, {
        persist: () => new Promise<Item[]>(() => {}),
      }),
    )
    await applied
    assert.deepEqual(memory.current, [{ id: "y" }, { id: "x" }])
  })

  it("keeps every successful mutation when overlapping snapshot writes all fail", async () => {
    const memory = { current: [{ id: "x" }] }
    const version = { current: 0 }
    const releases: Array<() => void> = []
    const persist = async (): Promise<Item[]> => {
      await new Promise<void>((resolve) => releases.push(resolve))
      throw new Error("transaction aborted")
    }
    // POST Y succeeds; its snapshot write is still blocked.
    const createGen = ++version.current
    await runListMutation(
      (items) => [{ id: "y" }, ...items],
      mutationDeps(memory, createGen, version, { persist }),
    )
    assert.deepEqual(memory.current, [{ id: "y" }, { id: "x" }])
    // DELETE X succeeds on the same screen while the first write still waits
    // — its diff must run against the list that already contains Y.
    const deleteGen = ++version.current
    await runListMutation(
      (items) => items.filter((item) => item.id !== "x"),
      mutationDeps(memory, deleteGen, version, { persist }),
    )
    assert.deepEqual(memory.current, [{ id: "y" }])
    // Release and abort both writes: the successful POST must not disappear.
    releases.splice(0).forEach((release) => release())
    await flush()
    await flush()
    assert.deepEqual(memory.current, [{ id: "y" }])
  })

  it("discards the mutation when the session switched before apply", async () => {
    const memory = { current: [{ id: "x" }] }
    const version = { current: 1 }
    let persisted = false
    await runListMutation(
      (items) => [{ id: "y" }, ...items],
      mutationDeps(memory, 1, version, {
        readOwner: async () => "user-b",
        persist: async (_o, _m, seed) => {
          persisted = true
          return seed
        },
      }),
    )
    assert.deepEqual(memory.current, [{ id: "x" }])
    assert.equal(persisted, false)
  })

  it("applies locally without touching the snapshot when no owner is pinned", async () => {
    const memory = { current: [{ id: "x" }] }
    const version = { current: 1 }
    let persisted = false
    await runListMutation(
      (items) => [{ id: "y" }, ...items],
      mutationDeps(memory, 1, version, {
        owner: null,
        persist: async (_o, _m, seed) => {
          persisted = true
          return seed
        },
      }),
    )
    assert.deepEqual(memory.current, [{ id: "y" }, { id: "x" }])
    assert.equal(persisted, false)
  })

  it("applies the committed snapshot contents while still current", async () => {
    const memory = { current: [{ id: "x" }] }
    const version = { current: 1 }
    await runListMutation(
      (items) => [{ id: "y" }, ...items],
      mutationDeps(memory, 1, version, {
        persist: async () => [{ id: "y" }, { id: "x" }, { id: "from-other-tab" }],
      }),
    )
    await flush()
    assert.deepEqual(memory.current, [{ id: "y" }, { id: "x" }, { id: "from-other-tab" }])
  })

  it("skips the late snapshot apply once a newer generation lands", async () => {
    const memory = { current: [{ id: "x" }] }
    const version = { current: 1 }
    let release!: () => void
    const blocked = new Promise<Item[]>((resolve) => {
      release = () => resolve([{ id: "stale" }])
    })
    await runListMutation(
      (items) => [{ id: "y" }, ...items],
      mutationDeps(memory, 1, version, { persist: () => blocked }),
    )
    version.current += 1 // a newer mutation superseded this generation
    release()
    await flush()
    assert.deepEqual(memory.current, [{ id: "y" }, { id: "x" }])
  })
})

describe("tryPersistListSnapshot", () => {
  it("returns the persisted array on success", async () => {
    const result = await tryPersistListSnapshot(async () => itemsA, () => itemsB)
    assert.deepEqual(result, { status: "persisted", items: itemsA })
  })

  it("falls back to the in-memory diff when the cache write aborts", async () => {
    const result = await tryPersistListSnapshot(
      async () => {
        throw new Error("transaction aborted")
      },
      () => itemsB,
    )
    assert.deepEqual(result, { status: "cache_failed", items: itemsB })
  })
})
