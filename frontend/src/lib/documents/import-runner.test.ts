import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { createImportOwnerGuard, resolveImportOwner, runImportBatches, type ImportBatchResponse } from "./import-runner.ts"
import type { ImportItem } from "./obsidian-import.ts"

const item = (path: string): ImportItem => ({ path, body: "x", tags: [], aliases: [] })

describe("取り込みのバッチ送信", () => {
  it("すべてのバッチを選んだときのアカウントで送り、結果をまとめる", async () => {
    const sent: string[] = []
    const result = await runImportBatches({
      ownerId: "A",
      batches: [[item("a.md")], [item("b.md")]],
      initialSkipped: [{ path: "c.png", reason: "not_markdown" }],
      isActive: () => true,
      send: async (owner, batch) => {
        sent.push(`${owner}:${batch[0].path}`)
        return { created: [{ path: batch[0].path, id: batch[0].path }], skipped: [] }
      },
    })
    assert.deepEqual(sent, ["A:a.md", "A:b.md"])
    assert.equal(result.status, "done")
    if (result.status === "done") {
      assert.equal(result.created.length, 2)
      assert.equal(result.skipped.length, 1)
    }
  })

  it("送信中にアカウントが切り替わったら、次のバッチを送らず応答も使わない", async () => {
    let active = true
    const sent: string[] = []
    let release!: (value: ImportBatchResponse) => void
    const running = runImportBatches({
      ownerId: "A",
      batches: [[item("a.md")], [item("b.md")]],
      initialSkipped: [],
      isActive: () => active,
      send: (owner, batch) => {
        sent.push(`${owner}:${batch[0].path}`)
        return new Promise((resolve) => { release = resolve })
      },
    })
    await new Promise((r) => setTimeout(r, 0))
    active = false // B の認証イベント／サインアウト
    release({ created: [{ path: "a.md", id: "1" }], skipped: [] })
    assert.deepEqual(await running, { status: "aborted" })
    assert.deepEqual(sent, ["A:a.md"])
  })

  it("選んだあと送信前に切り替わっていたら、1件も送らない", async () => {
    const sent: string[] = []
    const result = await runImportBatches({
      ownerId: "A",
      batches: [[item("a.md")]],
      initialSkipped: [],
      isActive: () => false,
      send: async (owner) => { sent.push(owner); return { created: [], skipped: [] } },
    })
    assert.deepEqual(result, { status: "aborted" })
    assert.deepEqual(sent, [])
  })

  it("失敗したバッチは failed としてスキップし、切替後の失敗は結果に入れない", async () => {
    const ok = await runImportBatches({
      ownerId: "A",
      batches: [[item("a.md")]],
      initialSkipped: [],
      isActive: () => true,
      send: async () => { throw new Error("network") },
    })
    assert.deepEqual(ok, { status: "done", created: [], skipped: [{ path: "a.md", reason: "failed" }] })

    let active = true
    const aborted = await runImportBatches({
      ownerId: "A",
      batches: [[item("a.md")], [item("b.md")]],
      initialSkipped: [],
      isActive: () => active,
      send: async () => { active = false; throw new Error("session mismatch") },
    })
    assert.deepEqual(aborted, { status: "aborted" })
  })

  it("選択直後の本人確認待ちに B へ切り替わり、確認が B で返っても計画を作らず送らない", async () => {
    const guard = createImportOwnerGuard()
    guard.observe("A") // 画面を開いたときの A
    let release!: (owner: string | null) => void
    const resolving = resolveImportOwner(guard, () => new Promise((r) => { release = r }))
    guard.observe("B") // 確認待ちの間の B の認証イベント
    release("B")
    assert.deepEqual(await resolving, { status: "aborted" })
  })

  it("確認待ちの間のサインアウトでも捨てる。同じ人の通知（token 更新など）では捨てない", async () => {
    const guard = createImportOwnerGuard()
    guard.observe("A")
    let release!: (owner: string | null) => void
    const signedOut = resolveImportOwner(guard, () => new Promise((r) => { release = r }))
    guard.observe(null)
    release("A")
    assert.deepEqual(await signedOut, { status: "aborted" })

    guard.observe("A")
    const same = resolveImportOwner(guard, () => new Promise((r) => { release = r }))
    assert.equal(guard.observe("A"), null)
    release("A")
    const result = await same
    assert.equal(result.status, "ok")
    if (result.status === "ok") assert.equal(result.owner, "A")
  })

  it("確認結果が最後に通知されたユーザーと違えば捨てる。ログインしていなければ signed_out", async () => {
    const guard = createImportOwnerGuard()
    guard.observe("A")
    assert.deepEqual(await resolveImportOwner(guard, async () => "B"), { status: "aborted" })
    assert.deepEqual(await resolveImportOwner(guard, async () => null), { status: "signed_out" })
  })

  it("本人確認のあと、同じ人の最初の通知が来ても読み込みを捨てない", async () => {
    const guard = createImportOwnerGuard() // まだ認証通知が1件も来ていない
    const resolved = await resolveImportOwner(guard, async () => "A") // 保存済み session から A
    assert.equal(resolved.status, "ok")
    assert.equal(guard.observe("A"), "first") // TOKEN_REFRESHED(A) / INITIAL_SESSION(A)
    assert.equal(guard.observe("A"), null)
    if (resolved.status === "ok") assert.equal(guard.accepts(resolved.token, "A"), true)
  })

  it("最初の通知が別の人なら、本人確認済みでも捨てる。そのあとの本当の切替は世代を進める", async () => {
    const guard = createImportOwnerGuard()
    const resolved = await resolveImportOwner(guard, async () => "A")
    assert.equal(resolved.status, "ok")
    assert.equal(guard.observe("B"), "first") // 初回通知なので世代は進めない
    if (resolved.status === "ok") assert.equal(guard.accepts(resolved.token, "A"), false)
    assert.equal(guard.observe(null), "changed") // サインアウトは本当の変更
  })

  it("本人確認待ちの間に、取り込み画面への最初の通知が B で届いたら、確認が B で返っても捨てる", async () => {
    const guard = createImportOwnerGuard() // A の初回通知はまだ届いていない
    let release!: (owner: string | null) => void
    const resolving = resolveImportOwner(guard, () => new Promise((r) => { release = r }))
    assert.equal(guard.observe("B"), "first") // SIGNED_IN(B) が最初の通知
    release("B")
    assert.deepEqual(await resolving, { status: "aborted" })
  })

  it("本人確認待ちの間に同じ人の token 更新だけなら捨てない", async () => {
    const guard = createImportOwnerGuard()
    guard.observe("A")
    let release!: (owner: string | null) => void
    const resolving = resolveImportOwner(guard, () => new Promise((r) => { release = r }))
    assert.equal(guard.observe("A"), null)
    release("A")
    assert.equal((await resolving).status, "ok")
  })
})
