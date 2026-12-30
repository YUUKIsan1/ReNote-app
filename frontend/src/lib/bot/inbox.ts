import { usageNotice } from "../../../../shared/ai-usage.ts"
// Home 「朝の受け取り」. Pure helpers shared by BotInboxSection and its tests.

export const INBOX_VISIBLE = 5
export const REVIEW_NOTE_MAX_CHARS = 500
export const UNDO_MS = 5000
export const REDO_SHORTCUTS = ["もっと短く", "冒頭を強く", "具体例を足す", "トーンを柔らかく", "構成を整理"] as const

export function appendRedoNote(current: string, suggestion: string): string | null {
  if (current.includes(suggestion)) return current
  const separator = current.trim() && !/[、。\s]$/u.test(current) ? "、" : ""
  const next = current + separator + suggestion
  return reviewNoteLength(next) <= REVIEW_NOTE_MAX_CHARS ? next : null
}

export type BotInboxItem = {
  draft_check?: import("../../../../shared/draft-quality.ts").DraftCheck
  id: string
  source_kind: "task" | "document"
  source_id: string
  source_href: string
  source_title: string | null
  result_href: string | null
  result_title: string | null
  completed_at: string
  bot_name: string
  task: { status: string; version: string | null } | null
}
export type BotInbox = { items: BotInboxItem[]; count: number; limit: number; next_cursor?: string | null }
export type BotReviewResponse = {
  review: {
    request_id: string
    decision: "accepted" | "redo"
    replayed: boolean
    task_update: "approved" | "skipped" | "not_applicable" | null
    task_message?: string
    reply: { usage_limited?: boolean; usage_day?: string; id: string; request_mode: string; due_at: string | null } | null
  }
}

const JST_OFFSET = 9 * 3_600_000
const jstParts = (ms: number) => {
  const d = new Date(ms + JST_OFFSET)
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, day: d.getUTCDate(), h: d.getUTCHours(), min: d.getUTCMinutes() }
}
const dayIndex = (ms: number) => Math.floor((ms + JST_OFFSET) / 86_400_000)

/** JST arrival label: 「今朝 4:12」「今日 13:05」「昨日 22:10」「12/1 9:00」. */
export function inboxArrivalLabel(completedAt: string, now = Date.now()): string {
  const at = Date.parse(completedAt)
  if (!Number.isFinite(at)) return ""
  const p = jstParts(at)
  const time = `${p.h}:${String(p.min).padStart(2, "0")}`
  const diff = dayIndex(now) - dayIndex(at)
  if (diff === 0) return `${p.h < 12 ? "今朝" : "今日"} ${time}`
  if (diff === 1) return `昨日 ${time}`
  return `${p.m}/${p.day} ${time}`
}

/** Newest first. Five initially; callers expand visibleLimit while paging with the initial count baseline. */
export function inboxView(items: BotInboxItem[], count: number, hidden: ReadonlySet<string> = new Set(), visibleLimit = INBOX_VISIBLE) {
  const shown = items.filter(item => !hidden.has(item.id))
    .sort((a, b) => Date.parse(b.completed_at) - Date.parse(a.completed_at) || (a.id < b.id ? 1 : -1))
  const total = Math.max(0, Math.max(count, items.length) - hidden.size)
  const visible = shown.slice(0, visibleLimit)
  return { visible, more: Math.max(0, total - visible.length) }
}

/** Trimmed code points, like the Worker's 1–500 character rule. */
export function reviewNoteLength(value: string): number {
  return Array.from(value.trim()).length
}
export function reviewNoteValid(value: string): boolean {
  const length = reviewNoteLength(value)
  return length >= 1 && length <= REVIEW_NOTE_MAX_CHARS
}

export function acceptedBody(item: BotInboxItem, operationId: string) {
  return {
    decision: "accepted" as const,
    client_operation_id: operationId,
    ...(item.result_href && item.task?.version ? { expected_task_version: item.task.version } : {}),
  }
}
export function redoBody(note: string, operationId: string) {
  return { decision: "redo" as const, note: note.trim(), client_operation_id: operationId }
}

/** Toast text after the server answered. */
export function reviewResultMessage(response: BotReviewResponse["review"], showLimit = true): string {
  if (response.decision === "redo") {
    const saved = response.reply?.request_mode === "overnight" ? "やり直しを依頼しました。朝までに届きます。" : "やり直しを依頼しました。"
    return showLimit && response.reply?.usage_limited ? saved + usageNotice : saved
  }
  if (response.task_update === "approved") return "受け取りました。タスクを承認済みにしました。"
  if (response.task_update === "skipped") return `受け取りました。${response.task_message ?? "タスクは開いて確認してください"}`
  return "受け取りました。"
}

export function reviewErrorMessage(code: string | undefined): string {
  switch (code) {
    case "reference_ambiguous": return "元の依頼の参照条件を確認できません。条件を明記して、新しく依頼してください。"
    case "snapshot_too_large": return "元の依頼と修正指示の合計が上限を超えています。指示を短くするか、新しく依頼してください。"
    case "review_exists": return "この依頼はもう確認済みです。"
    case "pending_request_exists": return "この接続には未処理の依頼があるため、やり直しを保存できませんでした。"
    case "overnight_queue_full": return "今夜の依頼が上限のため、やり直しを保存できませんでした。"
    case "target_unavailable": case "reply_unavailable": case "assignee_unconfigured":
      return "対象か接続を確認できないため、やり直しを保存できませんでした。"
    default: return "保存できませんでした。時間をおいて再試行してください。"
  }
}
