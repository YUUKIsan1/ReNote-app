export const MAX_REFERENCE_DOCUMENTS = 12

// Old clients embedded links in the prompt. Never copy their saved labels into a new request,
// including a final line cut short by the reply byte limit.
export function stripReferenceLines(instruction: string): string {
  if (!instruction.includes("参考資料：[")) return instruction
  return instruction.split(/\r\n?|\n/).filter(line => !line.trimStart().startsWith("参考資料：[")).join("\n").trim()
}

export type InstructionReference = { id: string; title: string }

export function referenceLine(reference: InstructionReference): string {
  if (!/^[1-9]\d*$/.test(reference.id)) throw new Error("Invalid document reference")
  const title = (reference.title || "無題").replace(/[\r\n]+/g, " ").replace(/[\\[\]]/g, "\\$&")
  return `参考資料：[${title}](/documents/${reference.id})`
}
