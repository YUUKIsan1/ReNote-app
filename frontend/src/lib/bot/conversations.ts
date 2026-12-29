import { correctionNote } from "../../../../shared/draft-quality.ts"
import { splitOvernightInstruction } from "../../../../shared/bot-overnight.ts"
import { inspectReferenceLines } from "../../../../shared/bot-references.ts"
import { botDeadlineErrorMessage } from "../../../../shared/bot-deadline.ts"
export { formatBotDeadlineJst, botDeadlineErrorMessage } from "../../../../shared/bot-deadline.ts"

export type BotRequestMode = "deadline" | "immediate" | "overnight"
export type BotRequestPreferences = { mode: BotRequestMode; deadline: string; note?: string }
export const OVERNIGHT_NOTE_MAX_CHARS = 500
export const OVERNIGHT_COPY = "完了希望の朝7時に向けて、Botが夜間にまとめて作ります。Bot側の夜間設定が必要です。通知は保存時に送られる場合があります。"
/** Characters as the Worker counts them (code points), so emoji and rare kanji count once. */
export function overnightNoteLength(value: string): number {
  return Array.from(value.trim()).length
}
export type ConversationTurn = {
  source_attachment?: "none" | "title" | "body"
  draft_check?: import("../../../../shared/draft-quality.ts").DraftCheck
  id: string; conversation_id?: string; reply_to_request_id?: string | null; connection_id?: string
  source_kind: "task" | "document"; source_id?: string; source_href: string
  reference_needs_edit?: boolean; connection_disconnected?: boolean; target_status?: string | null
  operation: string; state: string; wake_state?: string | null; instruction?: string; created_at: string; expires_at?: string
  request_mode?: string; due_at?: string | null; result_href: string | null
  result_available?: boolean; result_title?: string | null; result_text?: string | null; result_text_truncated?: boolean
}

// Redos wrap the previous prompt, even when an ordinary request was rescheduled overnight.
// Keep every correction and the original user text. Only drop the generated overnight template.
export function reissueDraft(turn: ConversationTurn) {
  const { text, needsEdit } = inspectReferenceLines(turn.instruction ?? "")
  const prefix = "やり直し："
  const redo = text.startsWith(prefix)
  const parts = redo || turn.request_mode === "overnight" ? splitOvernightInstruction(text) : null
  const note = parts ? [parts.corrections, parts.note].filter(Boolean).join("\n\n") : text
  let incomplete = !text.trim()
  if (redo) {
    const separator = text.indexOf("\n\n")
    // Older saves stopped just before a Unicode character would cross 4096 bytes.
    incomplete = separator < 0 || !text.slice(prefix.length, separator).trim() || !text.slice(separator + 2).trim()
      || new TextEncoder().encode(text).length > 4096 - 4
  } else if (turn.request_mode === "overnight" && !parts) {
    incomplete = true
  }
  return { text, note, redo, incomplete, needsEdit: needsEdit || turn.reference_needs_edit }
}

// Never renew attachment access or truncate an earlier restriction.
export function draftCorrection(turn: ConversationTurn) {
  if (turn.state !== "completed" || !turn.result_href || turn.result_available === false) return ""
  const note = correctionNote(turn.draft_check)
  if (!note) return ""
  const prior = reissueDraft(turn)
  if (prior.incomplete || prior.needsEdit) return ""
  return `やり直し：${note}\n\n${prior.text}`
}

export function conversationItems<T extends Pick<ConversationTurn, "id" | "conversation_id" | "created_at">>(rows: T[]): T[] {
  const latest = new Map<string, T>()
  for (const row of [...rows].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))) {
    const key = row.conversation_id ?? row.id
    if (!latest.has(key)) latest.set(key, row)
  }
  return [...latest.values()]
}

export function completionDeadline(value: string, max: string, min?: string, now = Date.now()): string {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(value)) throw new Error("完了希望日時を入力してください。")
  const date = new Date(value)
  const [year, month, day, hour, minute] = value.split(/[-T:]/).map(Number)
  if (date.getFullYear() !== year || date.getMonth() + 1 !== month || date.getDate() !== day || date.getHours() !== hour || date.getMinutes() !== minute) throw new Error("完了希望日時を確認してください。")
  const due = date.getTime(), end = Date.parse(max), start = min === undefined ? now : Date.parse(min)
  if (!Number.isFinite(due) || !Number.isFinite(end) || !Number.isFinite(start) || due <= now || due < start || due > end) throw new Error(botDeadlineErrorMessage(min))
  return new Date(due).toISOString()
}

export function localDeadlineValue(iso: string, roundUp = false): string {
  const time = Date.parse(iso)
  if (!Number.isFinite(time)) return ""
  const date = new Date(roundUp ? Math.ceil(time / 60_000) * 60_000 : time)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}T${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`
}
