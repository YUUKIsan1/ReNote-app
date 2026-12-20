import { useMemo } from "react"
import ReactMarkdown from "react-markdown"
import type { Components, Options } from "react-markdown"
import remarkGfm from "remark-gfm"
import {
  createMarkdownComponents,
  markdownBodyClassName,
  type MarkdownDensity,
} from "@/lib/markdown/markdown-components"
import { remarkObsidianSyntax, type ObsidianSyntaxOptions } from "@/lib/markdown/obsidian-syntax"

/**
 * Markdown 描画の共通部品（/ 親 ）。
 * 編集プレビュー・Document 詳細・公開 Post・SectionApproval で同じ要素定義を使う。
 */
export function MarkdownContent({
  className,
  components,
  density = "reading",
  markdown,
  obsidian,
  rehypePlugins,
}: {
  className?: string
  /** 共通定義に上書き・追加する要素（公開 Post の広告マーカーなど）。 */
  components?: Components
  density?: MarkdownDensity
  markdown: string
  /**
   * Obsidian 記法（[[wiki]]・![[埋め込み]]・callout）を解釈する。省略時は解釈しない。
   * 公開 Post（PublicPostBody）では渡さない。
   */
  obsidian?: ObsidianSyntaxOptions
  rehypePlugins?: Options["rehypePlugins"]
}) {
  const merged = useMemo(
    () => ({ ...createMarkdownComponents(density), ...(components ?? {}) }),
    [components, density],
  )

  const remarkPlugins = useMemo<NonNullable<Options["remarkPlugins"]>>(
    () => (obsidian ? [remarkGfm, [remarkObsidianSyntax, obsidian]] : [remarkGfm]),
    [obsidian],
  )

  return (
    <div className={`${markdownBodyClassName(density)}${className ? ` ${className}` : ""}`}>
      <ReactMarkdown components={merged} rehypePlugins={rehypePlugins} remarkPlugins={remarkPlugins}>
        {markdown}
      </ReactMarkdown>
    </div>
  )
}
