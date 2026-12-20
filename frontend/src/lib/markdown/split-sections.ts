export interface MarkdownSection {
  heading: string
  body: string
}

export function splitSections(outputMarkdown: string): MarkdownSection[] {
  const lines = outputMarkdown.split(/\r?\n/)
  const sections: MarkdownSection[] = []
  let current: MarkdownSection | null = null

  for (const line of lines) {
    const match = line.match(/^## (.+)$/)

    if (match) {
      if (current) sections.push({ ...current, body: current.body.trim() })
      current = { heading: match[1].trim(), body: "" }
      continue
    }

    if (current) {
      current.body = current.body ? `${current.body}\n${line}` : line
    }
  }

  if (current) sections.push({ ...current, body: current.body.trim() })

  return sections
}
