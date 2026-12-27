import { unified } from "unified"
import remarkParse from "remark-parse"
import remarkGfm from "remark-gfm"

export type ReviewBlock = {
  section_key: string
  section_excerpt: string
  start: number
  end: number
  type: string
}
const parser = unified().use(remarkParse).use(remarkGfm)
const renderedTypes = new Set([
  "heading",
  "paragraph",
  "list",
  "blockquote",
  "code",
  "table",
  "thematicBreak",
])
// Stable, non-cryptographic FNV-1a; no identifiers or security decisions use it.
function blockHash(value: string) {
  let hash = BigInt("0xcbf29ce484222325")
  for (const byte of new TextEncoder().encode(value))
    hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * BigInt("0x100000001b3"))
  return hash.toString(16).padStart(16, "0")
}
export function reviewBlocks(markdown: string): ReviewBlock[] {
  const counts = new Map<string, number>()
  return parser
    .parse(markdown)
    .children.filter((node) => renderedTypes.has(node.type))
    .map((node) => {
      const start = node.position?.start.offset ?? 0,
        end = node.position?.end.offset ?? start
      const normalized = markdown.slice(start, end).trim().replace(/\s+/gu, " ")
      const hash = blockHash(normalized)
      const occurrence = counts.get(hash) ?? 0
      counts.set(hash, occurrence + 1)
      // Keep keys valid even in unusually large documents with >1000 repeats.
      const keyHash =
        occurrence < 1000
          ? hash
          : blockHash(`${normalized}\u0000${Math.floor(occurrence / 1000)}`)
      return {
        section_key: `b:${keyHash}:${occurrence % 1000}`,
        section_excerpt: Array.from(normalized).slice(0, 120).join(""),
        start,
        end,
        type: node.type,
      }
    })
}
export function reviewBlockId(key: string) {
  return `review-${key.replaceAll(":", "-")}`
}
export function groupReviewComments<T extends { section_key: string }>(
  blocks: ReviewBlock[],
  comments: T[],
) {
  const keys = new Set(blocks.map((b) => b.section_key)),
    grouped = new Map<string, T[]>()
  const document: T[] = [],
    moved: T[] = []
  for (const comment of comments) {
    if (comment.section_key === "doc") document.push(comment)
    else if (keys.has(comment.section_key))
      grouped.set(comment.section_key, [
        ...(grouped.get(comment.section_key) ?? []),
        comment,
      ])
    else moved.push(comment)
  }
  return { document, blocks: grouped, moved }
}
export function canShareForReview(document: {
  protection_enabled?: boolean
  content_format?: string
}) {
  return !document.protection_enabled && document.content_format !== "sheet"
}
