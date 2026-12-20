import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import ReactMarkdown from "react-markdown"
import remarkGfm from "remark-gfm"
import { createMarkdownComponents } from "./markdown-components.ts"
import {
  calloutTone,
  parseWikiTarget,
  remarkObsidianSyntax,
  wikiLabel,
  type ObsidianSyntaxOptions,
} from "./obsidian-syntax.ts"

function render(markdown: string, options: ObsidianSyntaxOptions = {}) {
  return renderToStaticMarkup(
    createElement(
      ReactMarkdown,
      { components: createMarkdownComponents("reading"), remarkPlugins: [remarkGfm, [remarkObsidianSyntax, options]] },
      markdown,
    ),
  )
}

describe("parseWikiTarget", () => {
  it("note / 見出し / 別名を分ける", () => {
    assert.deepEqual(parseWikiTarget(" 会議 # 議題 | 別名 ", false), { note: "会議", heading: "議題", alias: "別名", embed: false })
    assert.deepEqual(parseWikiTarget("a", true), { note: "a", embed: true })
    assert.equal(parseWikiTarget("  ", false), null)
    assert.equal(parseWikiTarget("x".repeat(201), false), null)
  })
  it("表示名は 別名 → ノート > 見出し → ノート", () => {
    assert.equal(wikiLabel({ note: "a", alias: "b", embed: false }), "b")
    assert.equal(wikiLabel({ note: "a", heading: "h", embed: false }), "a > h")
    assert.equal(wikiLabel({ note: "", heading: "h", embed: false }), "h")
  })
})

describe("wiki リンク", () => {
  it("解決できないものはリンクにせず点線の文字で出す", () => {
    const html = render("前 [[会議メモ|会議]] 後")
    assert.match(html, /<span[^>]*data-wiki="unresolved"[^>]*>会議<\/span>/)
    assert.doesNotMatch(html, /<a /)
    assert.match(html, /前 <span/)
    assert.match(html, /<\/span> 後/)
  })
  it("resolver がアプリ内の /documents/<数字> を返したときだけリンクにする（同じタブ）", () => {
    const html = render("[[a]] [[b]] [[c]] [[d]]", {
      resolveNote: ({ note }) =>
        ({ a: "/documents/12", b: "javascript:alert(1)", c: "https://evil.example", d: "/documents/1?x" })[note],
    })
    assert.match(html, /<a [^>]*href="\/documents\/12">a<\/a>/)
    assert.doesNotMatch(html, /javascript:|evil\.example|\?x/)
    assert.equal((html.match(/data-wiki="unresolved"/g) ?? []).length, 3)
    assert.doesNotMatch(html, /target="_blank"/)
  })
  it("resolver に見出しと別名を渡す", () => {
    const seen: unknown[] = []
    render("[[a#h|x]]", { resolveNote: (t) => (seen.push(t), null) })
    assert.deepEqual(seen, [{ note: "a", heading: "h", alias: "x", embed: false }])
  })
  it("コード・既存リンクの中は書き換えない", () => {
    const html = render("`[[a]]`\n\n```\n[[b]]\n```\n\n[[[c]]](https://example.com)")
    assert.match(html, /<code[^>]*>\[\[a\]\]<\/code>/)
    assert.match(html, /\[\[b\]\]/)
    assert.doesNotMatch(html, /data-wiki/)
  })
  it("HTML として解釈しない", () => {
    const html = render("[[<img src=x onerror=alert(1)>|<b>x</b>]]")
    assert.doesNotMatch(html, /<img|<b>/)
    assert.match(html, /&lt;b&gt;x&lt;\/b&gt;/)
  })
  it("改行をまたぐもの・長すぎるものはそのまま文字", () => {
    assert.doesNotMatch(render(`[[${"x".repeat(201)}]]`), /data-wiki/)
    assert.doesNotMatch(render("[[a\nb]]"), /data-wiki/)
  })
})

describe("埋め込み ![[...]]", () => {
  it("ノートはリンク（解決時）か未解決のカード。中身は展開しない", () => {
    assert.match(render("![[a]]", { resolveNote: () => "/documents/3" }), /<a [^>]*href="\/documents\/3">埋め込み: a<\/a>/)
    assert.match(render("![[a]]"), /data-wiki="embed-unresolved"[^>]*>埋め込み: a</)
  })
  it("画像は https に解決できたときだけ img。それ以外は未取り込みの表示", () => {
    assert.match(render("![[p.png]]", { resolveImage: () => "https://cdn.example/p.png" }), /<img [^>]*src="https:\/\/cdn.example\/p.png"/)
    for (const bad of ["http://x/p.png", "javascript:alert(1)", "data:image/png;base64,AA", null]) {
      const html = render("![[p.png]]", { resolveImage: () => bad })
      assert.doesNotMatch(html, /<img/)
      assert.match(html, /画像: p.png（未取り込み）/)
    }
  })
  it("svg は画像として扱わない", () => {
    assert.doesNotMatch(render("![[a.svg]]", { resolveImage: () => "https://x/a.svg" }), /<img/)
  })
})

describe("長い名前の折り返し", () => {
  it("未解決の埋め込みカードは inline-flex を使わず、長い名前を画面内で折り返す", () => {
    const longName = `${"a".repeat(81)}.png`
    for (const html of [render(`![[${longName}]]`), render(`![[${"ノート".repeat(60)}]]`)]) {
      const cls = /<span class="([^"]*)" data-wiki="(?:image-missing|embed-unresolved)"/.exec(html)?.[1] ?? ""
      assert.match(cls, /\binline-block\b/)
      assert.match(cls, /\[overflow-wrap:anywhere\]/)
      assert.match(cls, /\bmax-w-full\b/)
      assert.doesNotMatch(cls, /inline-flex/)
    }
    // 文字は省略しない。
    assert.match(render(`![[${longName}]]`), new RegExp(`画像: ${longName}（未取り込み）`))
  })
  it("未解決のリンクも長い名前で折り返せる", () => {
    assert.match(render(`[[${"x".repeat(150)}]]`), /data-wiki="unresolved"/)
    assert.match(render(`[[${"x".repeat(150)}]]`), /\[overflow-wrap:anywhere\][^"]*" data-wiki="unresolved"/)
  })
})

describe("callout", () => {
  it("Object の継承プロパティ名でも既定名は「メモ」", () => {
    for (const type of ["constructor", "toString", "__proto__"]) {
      const html = render(`> [!${type}]\n> body`)
      if (!/data-callout=/.test(html)) continue
      assert.match(html, /data-callout-title="">メモ</, type)
      assert.doesNotMatch(html, /native code/)
    }
  })
  it("種類・見出し・折りたたみ記号を読む", () => {
    const html = render("> [!WARNING]- 気をつける\n> 本文 [[x]]")
    assert.match(html, /<aside [^>]*data-callout="warning"[^>]*data-callout-fold="closed"/)
    assert.match(html, /data-callout-title="">気をつける<\/div>/)
    assert.match(html, /<p[^>]*>本文 <span[^>]*data-wiki="unresolved"/)
    assert.doesNotMatch(html, /\[!WARNING\]/)
  })
  it("見出しがなければ日本語の既定名", () => {
    assert.match(render("> [!tip]\n> a"), /data-callout-title="">ヒント</)
    assert.match(render("> [!custom-x]\n> a"), /data-callout="custom-x"[\s\S]*>メモ</)
  })
  it("普通の引用と不正な種類はそのまま blockquote", () => {
    assert.match(render("> ふつう"), /<blockquote/)
    assert.match(render('> [!"><script>]\n> a'), /<blockquote/)
    assert.doesNotMatch(render('> [!"><script>]\n> a'), /<script/)
  })
  it("知らない種類は note の見た目", () => {
    assert.equal(calloutTone("zzz"), "note")
    assert.equal(calloutTone("danger"), "danger")
  })
})

describe("既定は解釈しない", () => {
  it("プラグインなしでは [[...]] は文字のまま（公開 Post など）", () => {
    const html = renderToStaticMarkup(
      createElement(ReactMarkdown, { components: createMarkdownComponents("reading"), remarkPlugins: [remarkGfm] }, "[[a]]\n\n> [!note]\n> b"),
    )
    assert.match(html, /\[\[a\]\]/)
    assert.match(html, /<blockquote/)
  })
})
