export const BOT_INSTRUCTION_LIMIT = 1000
export type InstructionReference = { id: string; title: string }

export const PROMPT_SHORTCUTS = [
  { label: "対象読者・狙い", text: "対象読者：\n狙い：" },
  { label: "避けたいこと（NG）", text: "避けたいこと（NG）：" },
  { label: "誤字・ファクトチェック", text: "誤字や表記の揺れを直し、事実関係を確認してください。" },
  { label: "競合調査・論点整理", text: "競合を調査し、論点と次のアクションを整理してください。" },
] as const

export function appendInstruction(current: string, addition: string, limit = BOT_INSTRUCTION_LIMIT, countCharacters = (value: string) => value.length): string | null {
  const next = addition ? (current ? `${current}\n\n${addition}` : addition) : current
  return countCharacters(next) <= limit ? next : null
}

const referencePattern = /^参考資料：\[((?:\\.|[^\\\]])*)\]\(\/documents\/([1-9]\d*)\)$/u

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

export function removeReference(instruction: string, id: string): string {
  const ranges: { index: number; end: number }[] = []
  let offset = 0
  for (const line of instruction.split("\n")) {
    if (referencePattern.exec(line)?.[2] === id) ranges.push({ index: offset, end: offset + line.length })
    offset += line.length + 1
  }
  let next = instruction
  for (const { index, end } of ranges.reverse()) {
    if (index >= 2 && next.slice(index - 2, index) === "\n\n") next = next.slice(0, index - 2) + next.slice(end)
    else next = next.slice(0, index) + next.slice(end).replace(/^\n\n/, "")
  }
  return next
}
