export type InstructionReference = { id: string; title: string }

export const referencePattern = /^参考資料：\[((?:\\.|[^\\\]])*)\]\(\/documents\/([1-9]\d*)\)$/u

export function referenceLine(reference: InstructionReference): string {
  if (!/^[1-9]\d*$/.test(reference.id)) throw new Error("Invalid document reference")
  const title = (reference.title || "無題").replace(/[\r\n]+/g, " ").replace(/[\\[\]]/g, "\\$&")
  return `参考資料：[${title}](/documents/${reference.id})`
}

/** The visible instruction is the source of truth, including after close, undo or manual edits. */
export function instructionReferences(instruction: string): InstructionReference[] {
  const references = new Map<string, InstructionReference>()
  for (const line of instruction.split("\n")) {
    const match = referencePattern.exec(line)
    if (match) references.set(match[2], { id: match[2], title: match[1].replace(/\\([\\[\]])/g, "$1") })
  }
  return [...references.values()]
}
