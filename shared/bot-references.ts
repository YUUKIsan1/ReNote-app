export const MAX_REFERENCE_DOCUMENTS = 12

export const REFERENCE_EDIT_MESSAGE = "「参考資料」の行を確認し、参照条件を文章で書き直してください。"

// Old attachments had an escaped label followed by a local document link.
// A bracketed label followed by prose can be the owner's restriction, not an attachment.
const label = /^参考資料：\[(?:\\.|[^\]\\])*\](.*)$/u
const documentLink = /^\(\/documents\/[1-9]\d*\)$/u

export function inspectReferenceLines(instruction: string) {
  if (!instruction.includes("参考資料：[")) return { text: instruction, needsEdit: false }
  let needsEdit = false
  const original = instruction.split(/\r\n?|\n/)
  const lines = original.filter(line => {
    const trimmed = line.trim()
    if (!trimmed.startsWith("参考資料：[")) return true
    const suffix = label.exec(trimmed)?.[1]
    if (suffix && documentLink.test(suffix)) return false
    if (suffix && !suffix.trimStart().startsWith("(")) return true
    // Never forward a possibly truncated title. A new submission must be corrected first.
    needsEdit = true
    return false
  })
  return { text: lines.length === original.length ? instruction : lines.join("\n").trim(), needsEdit }
}

export function stripReferenceLines(instruction: string): string {
  return inspectReferenceLines(instruction).text
}

export type InstructionReference = { id: string; title: string }

export function referenceLine(reference: InstructionReference): string {
  if (!/^[1-9]\d*$/.test(reference.id)) throw new Error("Invalid document reference")
  const title = (reference.title || "無題").replace(/[\r\n]+/g, " ").replace(/[\\[\]]/g, "\\$&")
  return `参考資料：[${title}](/documents/${reference.id})`
}
