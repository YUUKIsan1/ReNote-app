import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { createLinkIndexStore, type LinkIndexState } from "./link-index-store.ts"

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => { resolve = r })
  return { promise, resolve }
}

function setup(initialOwner: string | null) {
  const pending = new Map<string, ReturnType<typeof deferred<string[]>>[]>()
  const fetched: string[] = []
  const states: LinkIndexState<string>[] = []
  const store = createLinkIndexStore<string>({
    readOwner: async () => initialOwner,
    fetchForOwner: (owner) => {
      fetched.push(owner)
      const d = deferred<string[]>()
      pending.set(owner, [...(pending.get(owner) ?? []), d])
      return d.promise
    },
    onChange: (s) => states.push(s),
  })
  const respond = async (owner: string, entries: string[]) => {
    const queue = pending.get(owner) ?? []
    queue.shift()?.resolve(entries)
    await new Promise((r) => setTimeout(r, 0))
  }
  return { store, fetched, states, respond }
}

describe("link index store", () => {
  it("取得済みの A から B へ切り替えると、A の索引をすぐ捨てて B で取り直す", async () => {
    const { store, fetched, states, respond } = setup("A")
    await store.start()
    await respond("A", ["A-doc"])
    assert.deepEqual(store.current(), { ownerId: "A", entries: ["A-doc"] })

    store.setOwner("B")
    assert.equal(store.current(), null)
    assert.equal(states.at(-1), null)
    assert.deepEqual(fetched, ["A", "B"])
    await respond("B", ["B-doc"])
    assert.deepEqual(store.current(), { ownerId: "B", entries: ["B-doc"] })
  })

  it("A の応答待ちのあいだに B へ切り替えたら、遅れて返った A の応答は使わない", async () => {
    const { store, states, respond } = setup("A")
    await store.start()
    store.setOwner("B")
    await respond("A", ["A-doc"])
    assert.equal(store.current(), null)
    assert.equal(states.some((s) => s?.ownerId === "A"), false)
    await respond("B", ["B-doc"])
    assert.deepEqual(store.current(), { ownerId: "B", entries: ["B-doc"] })
  })

  it("サインアウトで索引を捨て、取得もしない", async () => {
    const { store, fetched, respond } = setup("A")
    await store.start()
    await respond("A", ["A-doc"])
    store.setOwner(null)
    assert.equal(store.current(), null)
    assert.deepEqual(fetched, ["A"])
  })

  it("A → B → A と戻っても、最後の A の応答だけを使う", async () => {
    const { store, fetched, respond } = setup("A")
    await store.start()
    store.setOwner("B")
    store.setOwner("A")
    assert.deepEqual(fetched, ["A", "B", "A"])
    await respond("A", ["old-A"])
    assert.equal(store.current(), null)
    await respond("A", ["new-A"])
    assert.deepEqual(store.current(), { ownerId: "A", entries: ["new-A"] })
  })

  it("同じアカウントの認証イベント（トークン更新）では取り直さない。dispose 後の応答は無視", async () => {
    const { store, fetched, states, respond } = setup("A")
    await store.start()
    store.setOwner("A")
    assert.deepEqual(fetched, ["A"])
    store.dispose()
    await respond("A", ["A-doc"])
    assert.equal(states.length, 0)
  })

  it("取得に失敗しても前の人の索引は出さない", async () => {
    const store = createLinkIndexStore<string>({
      readOwner: async () => "A",
      fetchForOwner: async () => { throw new Error("session_mismatch") },
      onChange: () => undefined,
    })
    await store.start()
    await new Promise((r) => setTimeout(r, 0))
    assert.equal(store.current(), null)
  })

  it("初回の本人確認を待つ間に B の認証イベントが来たら、遅れて返った A の確認結果を捨てる", async () => {
    const ownerCheck = deferred<string | null>()
    const fetched: string[] = []
    const pending = new Map<string, ReturnType<typeof deferred<string[]>>>()
    const store = createLinkIndexStore<string>({
      readOwner: () => ownerCheck.promise,
      fetchForOwner: (owner) => {
        fetched.push(owner)
        const d = deferred<string[]>()
        pending.set(owner, d)
        return d.promise
      },
      onChange: () => {},
    })
    const starting = store.start()
    store.setOwner("B")
    pending.get("B")!.resolve(["B-doc"])
    await new Promise((r) => setTimeout(r, 0))
    assert.deepEqual(store.current(), { ownerId: "B", entries: ["B-doc"] })

    ownerCheck.resolve("A")
    await starting
    assert.deepEqual(store.current(), { ownerId: "B", entries: ["B-doc"] })
    assert.deepEqual(fetched, ["B"])
  })

  it("初回の本人確認を待つ間に破棄されたら、何も取得しない", async () => {
    const ownerCheck = deferred<string | null>()
    const fetched: string[] = []
    const store = createLinkIndexStore<string>({
      readOwner: () => ownerCheck.promise,
      fetchForOwner: async (owner) => { fetched.push(owner); return [] },
      onChange: () => {},
    })
    const starting = store.start()
    store.dispose()
    ownerCheck.resolve("A")
    await starting
    assert.deepEqual(fetched, [])
  })
})
