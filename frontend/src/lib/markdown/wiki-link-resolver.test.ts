import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import ReactMarkdown from "react-markdown"
import remarkGfm from "remark-gfm"
import { createMarkdownComponents } from "./markdown-components.ts"
import { remarkObsidianSyntax } from "./obsidian-syntax.ts"
import { createWikiLinkOptions, normalizeLinkKey, resolveWikiNote, type DocumentLinkEntry } from "./wiki-link-resolver.ts"

const DOCS: DocumentLinkEntry[] = [
  { id: "1", title: "会議", path: "会議.md" },
  { id: "2", title: "会議", path: "仕事/会議.md" },
  { id: "3", title: "会議", path: "私用/会議.md" },
  { id: "4", title: "Readme", path: "a/b/README.md" },
  { id: "5", title: "手書きの Document", path: null },
  { id: "6", title: "重複", path: "x/重複.md" },
  { id: "7", title: "重複", path: "y/重複.md" },
  { id: "8", title: "Café", path: null },
]

describe("normalizeLinkKey", () => {
  it("NFC・小文字・.md と前後のスラッシュを落とす", () => {
    assert.equal(normalizeLinkKey("/Cafe\u0301.MD"), "café")
    assert.equal(normalizeLinkKey("a\\b/C.md/"), "a/b/c")
  })
})

describe("resolveWikiNote", () => {
  it("パス指定は完全一致、なければ末尾一致", () => {
    assert.equal(resolveWikiNote(DOCS, "仕事/会議"), "2")
    assert.equal(resolveWikiNote(DOCS, "b/readme"), "4")
    assert.equal(resolveWikiNote(DOCS, "z/会議"), null)
  })
  it("ファイル名が同じなら、同じフォルダ → ルートに近い順", () => {
    assert.equal(resolveWikiNote(DOCS, "会議", "私用/日記.md"), "3")
    assert.equal(resolveWikiNote(DOCS, "会議", "別/日記.md"), "1")
    assert.equal(resolveWikiNote(DOCS, "会議"), "1")
  })
  it("同じ深さで決まらなければ未解決", () => {
    assert.equal(resolveWikiNote(DOCS, "重複"), null)
    assert.equal(resolveWikiNote(DOCS, "重複", "x/other.md"), "6")
  })
  it("大文字小文字・合成文字の違いを無視し、パスのない Document はタイトルで当てる", () => {
    assert.equal(resolveWikiNote(DOCS, "README"), "4")
    assert.equal(resolveWikiNote(DOCS, "手書きの document"), "5")
    assert.equal(resolveWikiNote(DOCS, "Cafe\u0301"), "8")
  })
  it("ファイル名の一致をタイトルより優先する", () => {
    const docs = [{ id: "10", title: "目標", path: null }, { id: "11", title: "別タイトル", path: "目標.md" }]
    assert.equal(resolveWikiNote(docs, "目標"), "11")
  })
  it("ファイル名・タイトルで見つからなければ別名で当てる（重複は未解決）", () => {
    const docs = [
      { id: "20", title: "週次", path: "w/週次.md", aliases: ["定例", "Weekly"] },
      { id: "21", title: "別", path: "x/別.md", aliases: ["共通"] },
      { id: "22", title: "別2", path: "y/別2.md", aliases: ["共通"] },
      { id: "23", title: "定例", path: null },
    ]
    assert.equal(resolveWikiNote(docs, "weekly"), "20")
    assert.equal(resolveWikiNote(docs, "定例"), "23")
    assert.equal(resolveWikiNote(docs, "共通"), null)
  })
  it("見つからない・空・不正な id は未解決", () => {
    assert.equal(resolveWikiNote(DOCS, "存在しない"), null)
    assert.equal(resolveWikiNote(DOCS, "  "), null)
    assert.equal(resolveWikiNote([{ id: "1 OR 1=1", title: "x", path: null }], "x"), null)
  })
})

describe("createWikiLinkOptions + 描画", () => {
  it("解決できたものだけ /documents/<id> のリンクになる", () => {
    const html = renderToStaticMarkup(
      createElement(
        ReactMarkdown,
        {
          components: createMarkdownComponents("reading"),
          remarkPlugins: [remarkGfm, [remarkObsidianSyntax, createWikiLinkOptions(DOCS, "仕事/x.md")]],
        },
        "[[会議|今週の会議]] [[会議#議題]] ![[README]] [[重複]]",
      ),
    )
    assert.match(html, /<a [^>]*href="\/documents\/2">今週の会議<\/a>/)
    assert.match(html, /<a [^>]*href="\/documents\/2">会議 &gt; 議題<\/a>/)
    assert.match(html, /<a [^>]*href="\/documents\/4">埋め込み: README<\/a>/)
    assert.match(html, /data-wiki="unresolved"[^>]*>重複</)
  })
})
