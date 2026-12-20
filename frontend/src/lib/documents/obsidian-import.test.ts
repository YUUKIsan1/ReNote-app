import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  buildImportPlan,
  checkImportPath,
  collectTags,
  extractInlineTags,
  IMPORT_MAX_FILES,
  parseFrontmatter,
  stripCommonRoot,
  toImportBatches,
  type ImportSourceFile,
} from "./obsidian-import.ts"

function file(path: string, text: string | Uint8Array, size?: number): ImportSourceFile {
  const bytes = typeof text === "string" ? new TextEncoder().encode(text) : text
  return { path, size: size ?? bytes.length, read: async () => bytes.slice().buffer }
}

describe("checkImportPath", () => {
  it("相対の .md だけ通す", () => {
    assert.deepEqual(checkImportPath("仕事/会議.md"), { path: "仕事/会議.md" })
    assert.deepEqual(checkImportPath("a/../b.md"), { reason: "invalid_path" })
    assert.deepEqual(checkImportPath("/etc/x.md"), { reason: "invalid_path" })
    assert.deepEqual(checkImportPath("C:/x.md"), { reason: "invalid_path" })
    assert.deepEqual(checkImportPath(".obsidian/workspace.md"), { reason: "hidden" })
    assert.deepEqual(checkImportPath("a/画像.png"), { path: "a/画像.png" })
    assert.deepEqual(checkImportPath("a/図.svg"), { reason: "not_markdown" })
    assert.deepEqual(checkImportPath("a/資料.pdf"), { reason: "not_markdown" })
  })
  it("共通の Vault フォルダ名を外す", () => {
    assert.deepEqual(stripCommonRoot(["V/a.md", "V/b/c.md"]), ["a.md", "b/c.md"])
    assert.deepEqual(stripCommonRoot(["a.md", "V/b.md"]), ["a.md", "V/b.md"])
  })
})

describe("parseFrontmatter", () => {
  it("title / tags / aliases（ブロック・フロー・単数形）だけ読み、他は数える", () => {
    const fm = parseFrontmatter(
      "\uFEFF---\ntitle: \"会議メモ\"\ntags: [work, 'a/b']\nalias: 定例\naliases:\n  - Weekly\n  - '週次'\ncreated: 2026-10-14\ncssclass: x\n---\n本文\n",
    )
    assert.equal(fm.title, "会議メモ")
    assert.deepEqual(fm.tags, ["work", "a/b"])
    assert.deepEqual(fm.aliases, ["定例", "Weekly", "週次"])
    assert.equal(fm.ignoredKeys, 2)
    assert.equal(fm.body, "本文\n")
  })
  it("閉じていない・先頭でないものは本文のまま", () => {
    assert.equal(parseFrontmatter("---\ntitle: x\n本文").body, "---\ntitle: x\n本文")
    assert.equal(parseFrontmatter("a\n---\ntitle: x\n---\n").title, undefined)
  })
  it("tags: a b, c の空白・カンマ区切り", () => {
    assert.deepEqual(parseFrontmatter("---\ntags: a b, c\n---\n").tags, ["a", "b", "c"])
  })
  it("引用符の中のカンマでは分けない", () => {
    const fm = parseFrontmatter('---\naliases: ["Smith, Jane", \'O\'\'Neil\', weekly]\n---\n本文')
    assert.deepEqual(fm.aliases, ["Smith, Jane", "O'Neil", "weekly"])
    assert.equal(fm.unsupported, false)
  })
  it("インデントなしのリストも読む", () => {
    const fm = parseFrontmatter("---\ntags:\n- work\n- project\ncreated: x\n---\n本文")
    assert.deepEqual(fm.tags, ["work", "project"])
    assert.equal(fm.ignoredKeys, 1)
    assert.equal(fm.body, "本文")
  })
  it("読めない形（ブロック・複数行・入れ子など）は unsupported で frontmatter を本文に残す", () => {
    for (const text of [
      "---\ntitle: |\n  A multiline\n  title\n---\n本文",
      "---\ntitle: >\n  folded\n---\n本文",
      "---\ntitle: A\n  continued\n---\n本文",
      "---\naliases: [[a, b]]\n---\n本文",
      "---\naliases: [\"open\n---\n本文",
      "---\ntags: {a: 1}\n---\n本文",
      "---\naliases:\n  - \"esc\\\"aped\"\n---\n本文",
      "---\naliases:\n  - &anchor x\n---\n本文",
    ]) {
      const fm = parseFrontmatter(text)
      assert.equal(fm.unsupported, true, text)
      assert.equal(fm.body, text, text)
      assert.equal(fm.title, undefined, text)
      assert.deepEqual(fm.aliases, [], text)
    }
  })
  it("未知の項目の複数行の値は無視して、既知の項目は読む", () => {
    const fm = parseFrontmatter("---\ndescription: |\n  long\n  text\ntitle: T\n---\n本文")
    assert.equal(fm.title, "T")
    assert.equal(fm.unsupported, false)
    assert.equal(fm.ignoredKeys, 1)
  })
})

describe("タグ", () => {
  it("本文の #tag を拾い、見出し・コード・数字だけは除く", () => {
    const body = "# 見出し\n#tag1 と #入れ子/タグ (#x)\n`#code`\n```\n#fenced\n```\n#2026 a#b"
    assert.deepEqual(extractInlineTags(body), ["tag1", "入れ子/タグ", "x"])
  })
  it("frontmatter と本文をまとめて正規化（重複除去・12個まで）", () => {
    assert.deepEqual(collectTags(["Work", "a/b"], "#work #新規"), ["work", "a-b", "新規"])
    assert.equal(collectTags(Array.from({ length: 20 }, (_, i) => `t${i}`), "").length, 12)
  })
})

describe("buildImportPlan", () => {
  it("取り込む分とスキップ理由を分ける", async () => {
    const plan = await buildImportPlan([
      file("V/a.md", "---\ntitle: A\naliases: [エー]\n---\n本文 #tag"),
      file("V/.obsidian/app.md", "x"),
      file("V/img.png", "x"),
      file("V/doc.pdf", "x"),
      file("V/big.md", "x", 2_000_000),
      file("V/bad.md", new Uint8Array([0xff, 0xfe, 0x00])),
    ])
    assert.deepEqual(plan.items, [{ path: "a.md", title: "A", body: "本文 #tag", tags: ["tag"], aliases: ["エー"] }])
    assert.deepEqual(plan.skipped, [
      { path: ".obsidian/app.md", reason: "hidden" },
      { path: "img.png", reason: "invalid_image" },
      { path: "doc.pdf", reason: "not_markdown" },
      { path: "big.md", reason: "too_large" },
      { path: "bad.md", reason: "invalid_text" },
    ])
  })
  it("300件を超えた分・合計 20MB を超えた分はスキップ", async () => {
    const many = Array.from({ length: IMPORT_MAX_FILES + 2 }, (_, i) => file(`n${i}.md`, "x"))
    const plan = await buildImportPlan(many)
    assert.equal(plan.items.length, IMPORT_MAX_FILES)
    assert.equal(plan.skipped.filter((s) => s.reason === "count_exceeded").length, 2)
    const heavy = Array.from({ length: 21 }, (_, i) => file(`h${i}.md`, "x", 1_000_000))
    const heavyPlan = await buildImportPlan(heavy)
    assert.equal(heavyPlan.items.length, 20)
    assert.equal(heavyPlan.skipped[0].reason, "total_exceeded")
  })
})

describe("toImportBatches", () => {
  it("50件ごと、かつ約5MBを超えないように分ける", () => {
    const small = Array.from({ length: 120 }, (_, i) => ({ path: `${i}.md`, body: "x", tags: [], aliases: [] }))
    assert.deepEqual(toImportBatches(small).map((b) => b.length), [50, 50, 20])
    const big = Array.from({ length: 12 }, (_, i) => ({ path: `${i}.md`, body: "x".repeat(1_000_000), tags: [], aliases: [] }))
    assert.deepEqual(toImportBatches(big).map((b) => b.length), [5, 5, 2])
  })
})
