import { MarkdownContent } from "@/components/markdown/MarkdownContent"

export function MarkdownRenderer({ markdown }: { markdown: string }) {
  return <MarkdownContent density="reading" markdown={markdown} />
}
