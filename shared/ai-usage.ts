export const usageLabels = {
  context: "文脈パック",
  embedding: "埋め込み",
  quality: "下書きの品質チェック",
  parse: "一行入力のAI解析",
  summary: "要約",
  suggest: "次のタスクの提案",
  request: "依頼",
} as const

export type UsageStatus = { usage_limited?: boolean; usage_day?: string; usage_deferred?: boolean }
export type UsageKind = keyof typeof usageLabels
export type UsageTotals = { count: number; input_bytes: number; output_bytes: number; elapsed_ms: number }
export type UsageReport = {
  day: string
  since: string
  reset: string
  items: { kind: UsageKind; limit: number; today: UsageTotals; last30: UsageTotals }[]
}
export const usageNotice = "今日の上限に達したため簡易版で動いています。"
export const usageDeferredNotice = "混み合っているため、一時的に簡易版で動いています。"
