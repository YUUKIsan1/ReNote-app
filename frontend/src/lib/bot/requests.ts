export type WakeCode = "unconfigured" | "accepted" | "rejected" | "unknown" | "reserved" | "skipped" | "stopped"
type BotRequestDeadlineWindow = { min_due_at: string; recommended_due_at: string; max_due_at: string }

export type BotRequestConnectionChoice = {
  id: string; client_name: string | null; redirect_host: string | null
  can_draft: boolean; can_status: boolean; can_wake: boolean
  deadline_window?: BotRequestDeadlineWindow
}
export type BotRequestAssigneeChoice = Omit<BotRequestConnectionChoice, "id"> & {
  slot: "grok" | "reno" | "cos" | "muse"; label: string
  connection_id: string | null; connection_stale?: boolean
}
export type BotRequestPreview = {
  task_body_supported?: boolean
  task_body_attachment_bytes?: number
  request_options?: { enabled: boolean; max_due_at: string; min_due_at?: string; recommended_due_at?: string }
  /** present only while the Worker overnight switch is on. */
  overnight?: { enabled: boolean; limit: number; queues: { connection_id: string; pending: number }[] }
  version: string; title_preview: string; attachment_bytes: number
  attachment_limit: number; status: string
  connections: BotRequestConnectionChoice[]; assignees?: BotRequestAssigneeChoice[]
}

/** Use server guidance for the actual destination; old Workers keep their existing fallback. */
export function botRequestDeadlineOptions(preview: BotRequestPreview, connectionId?: string | null) {
  const id = connectionId === undefined
    ? (preview.assignees ? preview.assignees.find(item => item.slot === "muse")?.connection_id : preview.connections[0]?.id)
    : connectionId
  const window = preview.connections.find(item => item.id === id)?.deadline_window
  return preview.request_options && window ? { ...preview.request_options, ...window } : preview.request_options
}

export function wakeMessage(code: WakeCode): string {
  switch (code) {
    case "accepted":
      return "起動依頼を受け付けました。作業の完了ではありません。"
    case "reserved":
      return "起動を処理しています。作業の完了ではありません。"
    case "rejected":
      return "起動を受け付けられませんでした。依頼は保存されたままです。"
    case "unknown":
      return "起動結果を確認できません。依頼は保存されたままです。"
    case "skipped":
      return "起動依頼は受け付け済みです。作業の完了ではありません。"
    case "stopped":
      return "接続解除のため停止"
    default:
      return "保存済みです。依頼したBotに確認を頼んでください。"
  }
}

/** A stored acceptance is the only received start. Reservation stays retryable and is not one. */
export function canRetryWake(code: WakeCode): boolean {
  return code === "reserved" || code === "rejected" || code === "unknown" || code === "stopped"
}


/** Bound is not delivery. A wake is one attempt, and acceptance is not completion. */
export function assigneeDeliveryMessage(input: { bound: boolean; stale?: boolean; canWake: boolean }): string {
  if (input.stale) return "接続が無効です。保存しても届きません。"
  if (!input.bound) return "この担当には接続がありません。保存しても届きません。"
  if (!input.canWake) return "保存します。この担当が取りに来るまで、届いたことにはなりません。"
  return "保存後に、この担当の起動を1回試みます。受理は作業の完了ではありません。"
}

function requestPastDue(expiresAt: string | null | undefined, now: number): boolean {
  if (!expiresAt) return false
  const time = Date.parse(expiresAt)
  return Number.isFinite(time) && time <= now
}

/** A pending request can still be cancelled or resent only before its own deadline. */
export function requestIsOpen(state: string, expiresAt?: string | null, now = Date.now()): boolean {
  return state === "pending" && !requestPastDue(expiresAt, now)
}

type HistoryState = { state: string; reference_needs_edit?: boolean; expires_at?: string; connection_disconnected?: boolean }

export function requestDisconnected(item: HistoryState): boolean {
  return item.connection_disconnected === true && requestIsOpen(item.state, item.expires_at)
}

export function historyStateLabel(item: HistoryState): string {
  if (item.reference_needs_edit && requestIsOpen(item.state, item.expires_at)) return "要修正（参照条件）"
  return requestDisconnected(item) ? "接続切れ" : requestStateLabel(item.state, item.expires_at)
}

export const REFERENCE_HOLD_GUIDE = "参照条件を確認できないため、依頼を保留しています。この依頼を取り消し、条件を明記して新しく依頼してください。"
export const DISCONNECTED_GUIDE = "この依頼の接続は切れています。新しい接続へ出し直してください。"
export const REISSUED_NOTICE = "新しい依頼を保存しました。固定の担当は変わりません。元の依頼は取り消すか期限が切れるまで残ります。"

export function requestStateLabel(state: string, expiresAt?: string | null, now = Date.now()): string {
  if (state === "expired" || (state === "pending" && requestPastDue(expiresAt, now))) return "期限切れ"
  switch (state) {
    case "pending":
      return "未処理"
    case "completed":
      return "結果を保存しました"
    case "cancelled":
      return "取り消しました"
    case "expired":
      return "期限切れ"
    default:
      return "状態を確認できません"
  }
}

/** Only persisted delivery states can be presented as notification outcomes. */
export function knownWake(value: string | null | undefined): WakeCode | null {
  if (value === "accepted" || value === "reserved" || value === "rejected" || value === "unknown" || value === "stopped") return value
  return null
}
