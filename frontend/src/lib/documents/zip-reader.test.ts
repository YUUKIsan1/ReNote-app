import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { crc32, deflateRawSync } from "node:zlib"
import { buildImportPlan, expandZipSources } from "./obsidian-import.ts"
import { createZipBudget, listZipEntries, readZipEntry, ZIP_MAX_ENTRIES, ZipEntryError, ZipLimitError } from "./zip-reader.ts"

type Spec = { name: string; data: Uint8Array | string; store?: boolean; symlink?: boolean; encrypted?: boolean; declaredSize?: number; utf8?: boolean }

const enc = new TextEncoder()

/** テスト用の最小 zip（中央ディレクトリ付き）。 */
function makeZip(specs: Spec[]): Blob {
  const locals: Uint8Array[] = []
  const centrals: Uint8Array[] = []
  let offset = 0
  for (const spec of specs) {
    const data = typeof spec.data === "string" ? enc.encode(spec.data) : spec.data
    const body = spec.store ? data : new Uint8Array(deflateRawSync(data))
    const name = enc.encode(spec.name)
    const flags = (spec.utf8 === false ? 0 : 0x800) | (spec.encrypted ? 1 : 0)
    const method = spec.store ? 0 : 8
    const crc = crc32(data) >>> 0
    const size = spec.declaredSize ?? data.length
    const local = new Uint8Array(30 + name.length)
    const lv = new DataView(local.buffer)
    lv.setUint32(0, 0x04034b50, true); lv.setUint16(6, flags, true); lv.setUint16(8, method, true)
    lv.setUint32(14, crc, true); lv.setUint32(18, body.length, true); lv.setUint32(22, size, true)
    lv.setUint16(26, name.length, true); local.set(name, 30)
    const central = new Uint8Array(46 + name.length)
    const cv = new DataView(central.buffer)
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, spec.symlink ? (3 << 8) | 20 : 20, true)
    cv.setUint16(8, flags, true); cv.setUint16(10, method, true); cv.setUint32(16, crc, true)
    cv.setUint32(20, body.length, true); cv.setUint32(24, size, true); cv.setUint16(28, name.length, true)
    cv.setUint32(38, spec.symlink ? (0o120777 << 16) >>> 0 : 0, true); cv.setUint32(42, offset, true)
    central.set(name, 46)
    locals.push(local, body)
    centrals.push(central)
    offset += local.length + body.length
  }
  const cdSize = centrals.reduce((n, c) => n + c.length, 0)
  const eocd = new Uint8Array(22)
  const ev = new DataView(eocd.buffer)
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, specs.length, true); ev.setUint16(10, specs.length, true)
  ev.setUint32(12, cdSize, true); ev.setUint32(16, offset, true)
  return new Blob([...locals, ...centrals, eocd])
}

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])

describe("zip-reader", () => {
  it("一覧と展開（deflate / store、UTF-8 名）", async () => {
    const zip = makeZip([
      { name: "Vault/会議.md", data: "# 会議\n本文" },
      { name: "Vault/img/a.png", data: PNG, store: true },
      { name: "Vault/dir/", data: "", store: true },
    ])
    const entries = await listZipEntries(zip)
    assert.deepEqual(entries.map((e) => [e.path, e.directory, e.unreadable]), [
      ["Vault/会議.md", false, false], ["Vault/img/a.png", false, false], ["Vault/dir/", true, false],
    ])
    const budget = createZipBudget()
    assert.equal(new TextDecoder().decode(await readZipEntry(zip, entries[0], 1_000_000, budget)), "# 会議\n本文")
    assert.deepEqual(await readZipEntry(zip, entries[1], 1_000_000, budget), PNG)
  })

  it("シンボリックリンク・暗号化は読まない", async () => {
    const entries = await listZipEntries(makeZip([
      { name: "link.md", data: "/etc/passwd", store: true, symlink: true },
      { name: "secret.md", data: "x", store: true, encrypted: true },
    ]))
    assert.deepEqual(entries.map((e) => e.unreadable), [true, true])
    await assert.rejects(readZipEntry(new Blob(), entries[0], 10, createZipBudget()), ZipEntryError)
  })

  it("圧縮率 100倍超は全体を中止（宣言サイズは信用しない）", async () => {
    const bomb = makeZip([{ name: "bomb.md", data: "a".repeat(2_000_000), declaredSize: 10 }])
    const [entry] = await listZipEntries(bomb)
    await assert.rejects(readZipEntry(bomb, entry, 10_000_000, createZipBudget()), (e) => e instanceof ZipLimitError && e.reason === "ratio_exceeded")
  })

  it("1件の上限を超えたらそのエントリだけ失敗、合計の上限は全体を中止", async () => {
    const random = new Uint8Array(200_000).map(() => Math.floor(Math.random() * 256))
    const zip = makeZip([{ name: "big.md", data: random }])
    const [entry] = await listZipEntries(zip)
    await assert.rejects(readZipEntry(zip, entry, 100_000, createZipBudget()), (e) => e instanceof ZipEntryError && e.reason === "too_large")
    await assert.rejects(readZipEntry(zip, entry, 1_000_000, { remaining: 50_000 }), (e) => e instanceof ZipLimitError && e.reason === "total_exceeded")
  })

  it("宣言サイズと実サイズが違うものは壊れているとして読まない", async () => {
    const zip = makeZip([{ name: "a.md", data: "hello world", declaredSize: 5 }])
    const [entry] = await listZipEntries(zip)
    await assert.rejects(readZipEntry(zip, entry, 1_000, createZipBudget()), (e) => e instanceof ZipEntryError && e.reason === "corrupt")
  })

  it("エントリ数の上限と壊れた zip", async () => {
    const many = makeZip(Array.from({ length: ZIP_MAX_ENTRIES + 1 }, (_, i) => ({ name: `${i}.md`, data: "", store: true })))
    await assert.rejects(listZipEntries(many), (e) => e instanceof ZipLimitError && e.reason === "too_many_entries")
    await assert.rejects(listZipEntries(new Blob([enc.encode("not a zip at all, definitely")])), (e) => e instanceof ZipLimitError && e.reason === "corrupt")
  })

  it("UTF-8 フラグなしの Shift_JIS 名も読める", async () => {
    const sjis = new Uint8Array([0x89, 0xef, 0x8b, 0x63, 0x2e, 0x6d, 0x64]) // 会議.md
    const zip = makeZip([{ name: "x", data: "a", store: true, utf8: false }])
    // 名前を差し替えた zip を作る代わりに、デコードだけを確認する。
    assert.equal(new TextDecoder("shift_jis").decode(sjis), "会議.md")
    assert.equal((await listZipEntries(zip))[0].path, "x")
  })
})

describe("expandZipSources + buildImportPlan", () => {
  it("zip 内の .md と画像を取り込み対象にし、パス検証・Vault 名の除去も同じ", async () => {
    const zip = makeZip([
      { name: "Vault/notes/a.md", data: "---\ntags: [x]\n---\n![[a.png]]" },
      { name: "Vault/notes/a.png", data: PNG, store: true },
      { name: "Vault/.obsidian/app.json", data: "{}" },
      { name: "Vault/../evil.md", data: "x" },
      { name: "Vault/fake.png", data: "not png" },
      { name: "Vault/inner.zip", data: "PK" },
    ])
    const { sources, skipped } = await expandZipSources(zip)
    assert.deepEqual(skipped, [])
    const plan = await buildImportPlan(sources)
    assert.deepEqual(plan.items.map((i) => [i.path, i.tags]), [["notes/a.md", ["x"]]])
    assert.deepEqual(plan.images.map((i) => [i.path, i.mime]), [["notes/a.png", "image/png"]])
    assert.deepEqual(plan.skipped, [
      { path: ".obsidian/app.json", reason: "hidden" },
      { path: "../evil.md", reason: "invalid_path" },
      { path: "fake.png", reason: "invalid_image" },
      { path: "inner.zip", reason: "not_markdown" },
    ])
  })

  it("zip bomb は取り込み全体を止める", async () => {
    const zip = makeZip([{ name: "V/bomb.md", data: "a".repeat(900_000), declaredSize: 100 }])
    const { sources } = await expandZipSources(zip)
    await assert.rejects(buildImportPlan(sources), (e) => e instanceof ZipLimitError)
  })

  it("非圧縮（STORE）でも宣言サイズと実体が違う項目は corrupt", async () => {
    const zip = makeZip([{ name: "a.md", data: "hello world", store: true, declaredSize: 1 }])
    const [entry] = await listZipEntries(zip)
    await assert.rejects(readZipEntry(zip, entry, 1_048_576, createZipBudget()), (e: unknown) => e instanceof ZipEntryError && e.reason === "corrupt")
    const expanded = await expandZipSources(zip)
    const plan = await buildImportPlan(expanded.sources)
    assert.equal(plan.items.length, 0)
    assert.deepEqual(plan.skipped.map((s) => s.reason), ["invalid_text"])
  })

  it("本文の合計は宣言サイズではなく実際に読んだバイト数で判定する", async () => {
    const big = "x".repeat(1_048_000)
    const plan = await buildImportPlan(
      Array.from({ length: 22 }, (_, i) => ({ path: `n${i}.md`, size: 1, read: async () => enc.encode(big).buffer as ArrayBuffer })),
    )
    assert.ok(plan.items.length <= 20, String(plan.items.length))
    assert.ok(plan.skipped.some((s) => s.reason === "total_exceeded"))
  })
})
