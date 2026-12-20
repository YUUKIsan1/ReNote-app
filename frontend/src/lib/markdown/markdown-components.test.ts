import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import ReactMarkdown from "react-markdown"
import remarkGfm from "remark-gfm"
import { readFileSync } from "node:fs"
import { createMarkdownComponents, PUBLISHED_MARKDOWN_DENSITY, safeMarkdownHref } from "./markdown-components.ts"

function render(markdown: string, density: "compact" | "comfortable" | "reading" = "reading") {
  return renderToStaticMarkup(
    createElement(ReactMarkdown, { components: createMarkdownComponents(density), remarkPlugins: [remarkGfm] }, markdown),
  )
}

const SAMPLE = [
  "# 見出し",
  "",
  "- a",
  "- b",
  "",
  "| x | y |",
  "|---|---|",
  "| 1 | 2 |",
  "",
  "```",
  "const a = 1",
  "```",
  "",
  "[リンク](https://example.com) ![画像](https://example.com/a.png)",
].join("\n")

describe("shared markdown components", () => {
  it("renders headings, lists, GFM tables, code, links and images", () => {
    const html = render(SAMPLE)
    assert.match(html, /<h1 [^>]*>見出し<\/h1>/)
    assert.match(html, /<ul [^>]*>/)
    assert.match(html, /<div class="[^"]*overflow-x-auto[^"]*"><table/)
    assert.match(html, /<pre class="[^"]*overflow-x-auto[^"]*"><code/)
    assert.match(html, /<a [^>]*href="https:\/\/example.com"[^>]*rel="noopener noreferrer"[^>]*target="_blank"/)
    assert.match(html, /<img [^>]*loading="lazy"[^>]*src="https:\/\/example.com\/a.png"/)
  })

  it("keeps the same element structure regardless of density", () => {
    const strip = (html: string) => html.replace(/ class="[^"]*"/g, "")
    assert.equal(strip(render(SAMPLE, "compact")), strip(render(SAMPLE, "reading")))
    assert.equal(strip(render(SAMPLE, "comfortable")), strip(render(SAMPLE, "reading")))
  })

  it("does not render raw HTML", () => {
    const html = render('<script>alert(1)</script>\n\n<img src=x onerror="alert(1)">')
    assert.doesNotMatch(html, /<script/)
    assert.doesNotMatch(html, /<img/)
    assert.match(html, /&lt;script&gt;/)
  })

  it("drops unsafe link and image schemes", () => {
    assert.equal(safeMarkdownHref("javascript:alert(1)"), undefined)
    assert.equal(safeMarkdownHref(" JavaScript:alert(1)"), undefined)
    assert.equal(safeMarkdownHref("https://a.example"), "https://a.example")
    assert.equal(safeMarkdownHref("/documents/1"), "/documents/1")
    const html = render("[x](javascript:alert(1)) ![y](data:image/png;base64,AAAA)")
    assert.doesNotMatch(html, /javascript:/)
    assert.doesNotMatch(html, /<img/)
  })

  it("keeps internal links in the same tab", () => {
    const html = render("[doc](/documents/1)")
    assert.match(html, /<a [^>]*href="\/documents\/1"/)
    assert.doesNotMatch(html, /target="_blank"/)
  })

  it("keeps the start number of ordered lists", () => {
    const html = render("5. fifth\n6. sixth")
    assert.match(html, /<ol [^>]*start="5"/)
    assert.doesNotMatch(render("1. first\n2. second"), /start=/)
  })
})

describe("published look call sites", () => {
  const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8")

  it("uses the reading density for public surfaces and their previews", () => {
    assert.equal(PUBLISHED_MARKDOWN_DENSITY, "reading")
    for (const path of [
      "components/ads/PublicPostBody.tsx",
      "components/documents/DocumentDetailClient.tsx",
      "components/documents/DocumentBodyEditor.tsx",
    ]) {
      assert.match(read(path), /density=\{PUBLISHED_MARKDOWN_DENSITY\}/, path)
    }
    for (const path of ["components/posts/NewPostClient.tsx", "components/posts/EditPostClient.tsx"]) {
      assert.match(read(path), /previewDensity=\{PUBLISHED_MARKDOWN_DENSITY\}/, path)
    }
  })

  it("renders the post preview and the public post identically, classes included", () => {
    const sample = "# 見出し\n\n本文\n\n| a |\n|---|\n| 1 |\n\n`code`"
    assert.equal(render(sample, PUBLISHED_MARKDOWN_DENSITY), render(sample, "reading"))
    assert.notEqual(render(sample, "comfortable"), render(sample, PUBLISHED_MARKDOWN_DENSITY))
  })
})
