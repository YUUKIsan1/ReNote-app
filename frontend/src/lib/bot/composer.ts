import { referencePattern } from "../../../../shared/bot-references.ts"
export { instructionReferences, referenceLine, type InstructionReference } from "../../../../shared/bot-references.ts"

export const BOT_INSTRUCTION_LIMIT = 1000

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
