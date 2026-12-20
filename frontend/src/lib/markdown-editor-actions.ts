export type MarkdownEditorActionId =
  | "bold"
  | "italic"
  | "strikethrough"
  | "heading"
  | "quote"
  | "code"
  | "link"
  | "unordered-list"
  | "ordered-list"
  | "horizontal-rule"
  | "checklist"

export interface MarkdownEditorSelection {
  start: number
  end: number
}

export interface MarkdownEditorResult extends MarkdownEditorSelection {
  value: string
}

function wrapSelection(
  value: string,
  selection: MarkdownEditorSelection,
  prefix: string,
  suffix: string,
  placeholder: string,
): MarkdownEditorResult {
  const selected = value.slice(selection.start, selection.end)
  const insertText = selected || placeholder
  const nextValue =
    value.slice(0, selection.start) + prefix + insertText + suffix + value.slice(selection.end)

  const selectionStart = selection.start + prefix.length
  const selectionEnd = selectionStart + insertText.length

  return { value: nextValue, start: selectionStart, end: selectionEnd }
}

function insertText(
  value: string,
  selection: MarkdownEditorSelection,
  text: string,
  selectInserted = false,
): MarkdownEditorResult {
  const nextValue = value.slice(0, selection.start) + text + value.slice(selection.end)

  if (!selectInserted) {
    const cursor = selection.start + text.length
    return { value: nextValue, start: cursor, end: cursor }
  }

  return { value: nextValue, start: selection.start, end: selection.start + text.length }
}

function prefixLines(
  value: string,
  selection: MarkdownEditorSelection,
  prefix: string,
  ordered = false,
): MarkdownEditorResult {
  const blockStart = value.lastIndexOf("\n", selection.start - 1) + 1
  const blockEnd = selection.end > selection.start ? selection.end : selection.start
  const lineEndIndex = value.indexOf("\n", blockEnd)
  const blockEndExclusive = lineEndIndex === -1 ? value.length : lineEndIndex
  const block = value.slice(blockStart, blockEndExclusive)

  if (!block.trim()) {
    const linePrefix = ordered ? "1. " : prefix
    const nextValue =
      value.slice(0, blockStart) + linePrefix + value.slice(blockEndExclusive)
    const cursor = blockStart + linePrefix.length
    return { value: nextValue, start: cursor, end: cursor }
  }

  const lines = block.split("\n")
  let order = 1
  const nextBlock = lines
    .map((line) => {
      const trimmed = line.trimEnd()
      if (!trimmed) return line

      const withoutPrefix = ordered
        ? trimmed.replace(/^\d+\.\s+/, "")
        : trimmed.replace(/^[-*+]\s+/, "").replace(/^>\s+/, "")

      const nextPrefix = ordered ? `${order}. ` : prefix
      if (ordered) order += 1

      const leadingWhitespace = line.slice(0, line.length - trimmed.length)
      return `${leadingWhitespace}${nextPrefix}${withoutPrefix}`
    })
    .join("\n")

  const nextValue = value.slice(0, blockStart) + nextBlock + value.slice(blockEndExclusive)
  const delta = nextBlock.length - block.length

  return {
    value: nextValue,
    start: selection.start,
    end: selection.end + delta,
  }
}

export function applyMarkdownEditorAction(
  value: string,
  selection: MarkdownEditorSelection,
  action: MarkdownEditorActionId,
): MarkdownEditorResult {
  switch (action) {
    case "bold":
      return wrapSelection(value, selection, "**", "**", "太字")
    case "italic":
      return wrapSelection(value, selection, "*", "*", "斜体")
    case "strikethrough":
      return wrapSelection(value, selection, "~~", "~~", "取り消し線")
    case "heading":
      return prefixLines(value, selection, "### ")
    case "quote":
      return prefixLines(value, selection, "> ")
    case "code":
      return wrapSelection(value, selection, "`", "`", "code")
    case "link": {
      const selected = value.slice(selection.start, selection.end)
      if (selected) {
        return wrapSelection(value, selection, "[", "](url)", selected)
      }

      return wrapSelection(value, selection, "[", "](url)", "リンクテキスト")
    }
    case "unordered-list":
      return prefixLines(value, selection, "- ")
    case "ordered-list":
      return prefixLines(value, selection, "1. ", true)
    case "checklist":
      return prefixLines(value, selection, "- [ ] ")
    case "horizontal-rule": {
      const insertion = selection.start > 0 && value[selection.start - 1] !== "\n" ? "\n\n---\n\n" : "---\n\n"
      return insertText(value, selection, insertion)
    }
    default:
      return { value, start: selection.start, end: selection.end }
  }
}
