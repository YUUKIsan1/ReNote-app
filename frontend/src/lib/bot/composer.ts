export const BOT_INSTRUCTION_LIMIT = 1000

export const PROMPT_SHORTCUTS = [
  { label: "対象読者・狙い", text: "対象読者：\n狙い：" },
  { label: "避けたいこと（NG）", text: "避けたいこと（NG）：" },
  { label: "誤字・ファクトチェック", text: "誤字や表記の揺れを直し、事実関係を確認してください。" },
  { label: "競合調査・論点整理", text: "競合を調査し、論点と次のアクションを整理してください。" },
] as const

export function appendInstruction(current: string, addition: string): string | null {
  const next = addition ? (current ? `${current}\n\n${addition}` : addition) : current
  return next.length <= BOT_INSTRUCTION_LIMIT ? next : null
}
