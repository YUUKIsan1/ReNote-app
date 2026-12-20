import { createElement } from "react"
import type { Components } from "react-markdown"

/**
 * （親 ）: 編集プレビュー / Document 詳細 / 公開 Post で共通に使う Markdown の要素定義。
 * 生の HTML は描画しない（rehype-raw は使わない）。リンクは別タブ + noopener noreferrer。
 */
export type MarkdownDensity = "compact" | "comfortable" | "reading"

/** 公開面（公開 Post・Document 詳細）と、その仕上がりプレビューで使う密度。 */
export const PUBLISHED_MARKDOWN_DENSITY: MarkdownDensity = "reading"

export const MARKDOWN_LINK_REL = "noopener noreferrer"

const BODY_CLASS: Record<MarkdownDensity, string> = {
  compact: "min-w-0 max-w-none break-words text-xs leading-5 text-text-secondary",
  comfortable: "min-w-0 max-w-none break-words text-base leading-7 text-text-secondary",
  // スマホの閲覧モードは 17px・ゆったりした行間。md 以上は従来の 15px。
  reading:
    "min-w-0 max-w-none break-words [overflow-wrap:anywhere] text-[17px] leading-[1.85] md:text-[15px] md:leading-7 text-text-secondary [&_:is(h1,h2,h3)]:scroll-mt-20",
}

const HEADING_SIZE: Record<MarkdownDensity, [string, string, string]> = {
  compact: ["text-base", "text-sm", "text-xs"],
  comfortable: ["text-2xl", "text-xl", "text-lg"],
  reading: ["text-xl", "text-lg", "text-base"],
}

const SMALL_TEXT: Record<MarkdownDensity, string> = {
  compact: "text-[11px]",
  comfortable: "text-sm",
  reading: "text-[13px]",
}

export function markdownBodyClassName(density: MarkdownDensity) {
  return BODY_CLASS[density]
}

/** http(s) / mailto / 相対・アンカーだけをリンクにする。javascript: などは捨てる。 */
export function safeMarkdownHref(href: string | undefined) {
  if (!href) return undefined
  const trimmed = href.trim()
  if (/^(https?:|mailto:)/i.test(trimmed)) return trimmed
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return undefined
  return trimmed
}

export function createMarkdownComponents(density: MarkdownDensity): Components {
  const [h1, h2, h3] = HEADING_SIZE[density]
  const small = SMALL_TEXT[density]
  const heading = "mb-2 mt-5 font-semibold text-text-primary first:mt-0"

  return {
    h1: ({ children }) => createElement("h1", { className: `${heading} ${h1}` }, children),
    h2: ({ children }) => createElement("h2", { className: `${heading} ${h2}` }, children),
    h3: ({ children }) => createElement("h3", { className: `${heading} ${h3}` }, children),
    h4: ({ children }) => createElement("h4", { className: `${heading} ${h3}` }, children),
    p: ({ children }) => createElement("p", { className: "my-3 first:mt-0 last:mb-0" }, children),
    ul: ({ children }) => createElement("ul", { className: "my-3 list-disc space-y-1 pl-5" }, children),
    // react-markdown が渡す start（例: "5. ..." 始まり）を捨てない。
    ol: ({ children, start }) =>
      createElement("ol", { className: "my-3 list-decimal space-y-1 pl-5", start }, children),
    li: ({ children }) => createElement("li", { className: "pl-1" }, children),
    strong: ({ children }) => createElement("strong", { className: "font-semibold text-text-primary" }, children),
    blockquote: ({ children }) =>
      createElement("blockquote", { className: "my-3 border-l-2 border-border-default pl-3 text-text-muted" }, children),
    hr: () => createElement("hr", { className: "my-5 border-border-default" }),
    table: ({ children }) =>
      createElement(
        "div",
        { className: "my-4 max-w-full overflow-x-auto rounded-md border border-border-default" },
        createElement("table", { className: `min-w-full border-collapse text-left ${small}` }, children),
      ),
    th: ({ children }) =>
      createElement(
        "th",
        { className: "border-b border-border-default bg-hover px-3 py-2 font-semibold text-text-primary" },
        children,
      ),
    td: ({ children }) =>
      createElement("td", { className: "border-b border-border-default px-3 py-2 text-text-secondary" }, children),
    pre: ({ children }) =>
      createElement(
        "pre",
        { className: "my-3 max-w-full overflow-x-auto rounded-md bg-primary px-3 py-2 [&>code]:bg-transparent [&>code]:p-0" },
        children,
      ),
    code: ({ children }) =>
      createElement(
        "code",
        { className: `rounded bg-hover px-1 py-0.5 font-mono ${small} text-text-primary` },
        children,
      ),
    a: ({ children, href }) => {
      const safeHref = safeMarkdownHref(href)
      if (!safeHref) return createElement("span", null, children)
      const external = /^(https?:|mailto:)/i.test(safeHref)
      return createElement(
        "a",
        {
          className: "text-brand underline decoration-brand/40 underline-offset-2 hover:text-brand-hover",
          href: safeHref,
          ...(external ? { rel: MARKDOWN_LINK_REL, target: "_blank" } : {}),
        },
        children,
      )
    },
    img: ({ src, alt }) => {
      const safeSrc = typeof src === "string" && /^https?:/i.test(src.trim()) ? src.trim() : undefined
      if (!safeSrc) return null
      return createElement("img", {
        alt: alt ?? "",
        className: "my-3 h-auto max-w-full rounded-md",
        decoding: "async",
        loading: "lazy",
        referrerPolicy: "no-referrer",
        src: safeSrc,
      })
    },
  }
}
