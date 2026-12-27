"use client"

import {
  createElement,
  createContext,
  useContext,
  useMemo,
  type ComponentType,
  type ReactNode,
} from "react"
import type { Components, ExtraProps } from "react-markdown"
import { MarkdownContent } from "@/components/markdown/MarkdownContent"
import {
  createMarkdownComponents,
  PUBLISHED_MARKDOWN_DENSITY,
  type MarkdownDensity,
} from "@/lib/markdown/markdown-components"
import type { ObsidianSyntaxOptions } from "@/lib/markdown/obsidian-syntax"
import {
  reviewBlocks,
  reviewBlockId,
  type ReviewBlock,
} from "@/lib/documents/review-blocks"

type BlockProps = ExtraProps & {
  children?: ReactNode
  src?: string
  alt?: string
}
const ReviewCommentsContext = createContext<
  ((block: ReviewBlock) => ReactNode) | null
>(null)
function BlockComments({ block }: { block: ReviewBlock }) {
  const render = useContext(ReviewCommentsContext)
  return render?.(block)
}

const tags = [
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "p",
  "ul",
  "ol",
  "blockquote",
  "aside",
  "pre",
  "table",
  "hr",
] as const
export function ReviewMarkdown({
  markdown,
  density = PUBLISHED_MARKDOWN_DENSITY,
  httpsImagesOnly = false,
  obsidian,
  renderComments,
}: {
  markdown: string
  density?: MarkdownDensity
  httpsImagesOnly?: boolean
  obsidian?: ObsidianSyntaxOptions
  renderComments?: (block: ReviewBlock) => ReactNode
}) {
  const components = useMemo<Components>(() => {
    const byOffset = new Map(
      reviewBlocks(markdown).map((block) => [block.start, block]),
    )
    const base = createMarkdownComponents(density),
      result: Record<string, (props: BlockProps) => ReactNode> = {}
    for (const tag of tags) {
      const Base = (base[tag] ?? tag) as ComponentType<BlockProps>
      result[tag] = ({ node, ...props }: BlockProps) => {
        const content = createElement(Base, props)
        const block = byOffset.get(node?.position?.start.offset ?? -1)
        if (!block) return content
        return (
          <section
            id={reviewBlockId(block.section_key)}
            tabIndex={-1}
            className="my-4 min-w-0 scroll-mt-24 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-brand target:ring-2 target:ring-brand"
          >
            {content}
            <BlockComments block={block} />
          </section>
        )
      }
    }
    // Public review images accept HTTPS only and never send a referrer.
    if (httpsImagesOnly) {
      const Image = base.img as ComponentType<{ src?: string; alt?: string }>
      result.img = ({ src, alt }) =>
        typeof src === "string" && /^https:\/\//i.test(src) ? (
          <Image src={src} alt={alt} />
        ) : null
    }
    return result as Components
  }, [markdown, density, httpsImagesOnly])
  return (
    <ReviewCommentsContext.Provider value={renderComments ?? null}>
      <MarkdownContent
        density={density}
        markdown={markdown}
        obsidian={obsidian}
        components={components}
      />
    </ReviewCommentsContext.Provider>
  )
}
