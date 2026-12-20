"use client"

import type { Components } from "react-markdown"
import { MarkdownContent } from "@/components/markdown/MarkdownContent"
import { PUBLISHED_MARKDOWN_DENSITY } from "@/lib/markdown/markdown-components"
import { AdSlot } from "@/components/ads/AdSlot"

const MIN_BLOCKS_FOR_MID_AD = 6
const MID_AD_AFTER_BLOCK_COUNT = 3
const MID_AD_MARKER = "post.mid"

type HastNode = {
  type: string
  tagName?: string
  properties?: Record<string, unknown>
  children?: HastNode[]
}

type HastRoot = {
  type: "root"
  children: HastNode[]
}

/** Insert a marker element after N top-level block elements in the HAST (keeps Markdown AST intact). */
function rehypeInsertMidAd(enabled: boolean) {
  return () => (tree: HastRoot) => {
    if (!enabled) return

    const blockIndexes: number[] = []
    tree.children.forEach((child, index) => {
      if (child.type === "element") blockIndexes.push(index)
    })
    if (blockIndexes.length < MIN_BLOCKS_FOR_MID_AD) return

    const spliceAt = blockIndexes[MID_AD_AFTER_BLOCK_COUNT]
    if (spliceAt === undefined) return

    tree.children.splice(spliceAt, 0, {
      type: "element",
      tagName: "div",
      properties: {
        className: ["renote-ad-mid"],
        dataAdPlacement: MID_AD_MARKER,
      },
      children: [],
    })
  }
}

function isMidAdNode(node: HastNode | undefined) {
  return node?.properties?.dataAdPlacement === MID_AD_MARKER
}

export function PublicPostBody({
  body,
  showMidAd,
}: {
  body: string
  showMidAd: boolean
}) {
  const components: Components | undefined = showMidAd
    ? {
        div({ node, className, children, ...props }) {
          if (isMidAdNode(node as HastNode | undefined)) {
            return (
              <div className="my-6">
                <AdSlot label="本文中の広告" placement="post.mid" size="inline" />
              </div>
            )
          }
          return (
            <div className={className} {...props}>
              {children}
            </div>
          )
        },
      }
    : undefined

  return (
    <MarkdownContent
      className="mt-6"
      components={components}
      density={PUBLISHED_MARKDOWN_DENSITY}
      markdown={body}
      rehypePlugins={showMidAd ? [rehypeInsertMidAd(true)] : undefined}
    />
  )
}
