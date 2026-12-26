/**
 * （親 ）: 送信待ち（outbox）の見える化。DOM / IndexedDB に依存しない部分。
 * 一覧には本文を全部出さず、先頭の数文字だけを出す。
 */

export type OutboxStatusItem = {
  id: number
  path: string
  body: string
  createdAt?: number
  conflict?: boolean
  failedAt?: number
  lastError?: string
}

export type OutboxRowStatus = "pending" | "sending" | "failed" | "conflict"

export type OutboxRow = {
  id: number
  label: string
  preview: string
  status: OutboxRowStatus
  statusLabel: string
}

export type OutboxSummary = {
  pending: number
  sending: number
  failed: number
  conflicts: number
  /** 「送信待ち N件」の N（送信中を含む・失敗は別に数える）。 */
  waiting: number
  rows: OutboxRow[]
}

export const OUTBOX_PREVIEW_LENGTH = 20

export const OFFLINE_ACTION_REASON = "オフラインのため使えません。オンラインに戻ると使えます"

export const OFFLINE_BANNER_TEXT = "オフラインです。送信待ちの変更は接続が戻ると同期します"

const STATUS_LABEL: Record<OutboxRowStatus, string> = {
  pending: "送信待ち",
  sending: "送信中",
  failed: "失敗",
  conflict: "競合",
}

export function outboxItemLabel(item: Pick<OutboxStatusItem, "path">): string {
  if (item.path.startsWith("/api/v1/memos")) return "メモ"
  if (item.path.startsWith("/api/v1/tasks")) return "作業"
  if (item.path.startsWith("/api/v1/documents")) return "ドキュメント"
  if (item.path.startsWith("/api/v1/journal_entries")) return "ジャーナル"
  return "作成"
}

/** 再入力用に本文を取り出す（コピー用）。 */
export function outboxItemText(item: Pick<OutboxStatusItem, "body">): string {
  try {
    const parsed = JSON.parse(item.body) as Record<string, Record<string, unknown>>
    if (parsed.document) return [parsed.document.title, parsed.document.excerpt].filter(Boolean).join("\n")
    const payload = parsed.memo ?? parsed.task ?? parsed.journal_entry ?? parsed
    const text = payload.memo_text ?? payload.body ?? payload.title ?? payload.status
    return typeof text === "string" ? text : item.body
  } catch {
    return item.body
  }
}

/** 一覧に出す先頭の数文字。改行はつなげ、長ければ「…」で切る。 */
export function outboxPreview(text: string, length = OUTBOX_PREVIEW_LENGTH): string {
  const flat = text.replace(/\s+/g, " ").trim()
  const chars = Array.from(flat)
  if (chars.length <= length) return flat
  return `${chars.slice(0, length).join("")}…`
}

export function summarizeOutbox(items: OutboxStatusItem[], sendingId: number | null): OutboxSummary {
  const rows = items.map((item): OutboxRow => {
    const status: OutboxRowStatus = item.conflict ? "conflict" : item.failedAt != null ? "failed" : item.id === sendingId ? "sending" : "pending"
    return {
      id: item.id,
      label: outboxItemLabel(item),
      preview: outboxPreview(outboxItemText(item)),
      status,
      statusLabel: STATUS_LABEL[status],
    }
  })
  const count = (status: OutboxRowStatus) => rows.filter((row) => row.status === status).length
  const pending = count("pending")
  const sending = count("sending")
  const failed = count("failed")
  return { pending, sending, failed, conflicts: count("conflict"), waiting: pending + sending, rows }
}

/** 帯に出す件数の文言。何もなければ null。 */
export function outboxCountLabel(summary: Pick<OutboxSummary, "waiting" | "failed"> & { conflicts?: number }): string | null {
  const parts: string[] = []
  if (summary.waiting > 0) parts.push(`送信待ち ${summary.waiting}件`)
  if (summary.failed > 0) parts.push(`失敗 ${summary.failed}件`)
  if (summary.conflicts) parts.push(`競合 ${summary.conflicts}件`)
  return parts.length > 0 ? parts.join("・") : null
}

/**
 * review: 認証イベントで、表示中の行をすぐ消すべきか。
 * 表示中の持ち主がいて、次の subject が別人（またはサインアウト）なら true。
 */
export function shouldResetOutboxView(displayedOwner: string | null, nextOwner: string | null): boolean {
  return displayedOwner !== null && displayedOwner !== nextOwner
}
