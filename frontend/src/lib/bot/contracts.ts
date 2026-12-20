export const BOT_SCOPE_LABELS: Record<string, string> = {
  "tasks:read": "自分の作業一覧を読む",
  "resume:read": "自分のプロジェクトの続きを確認する",
  "documents:draft:create": "ドキュメントの下書きを作成する",
  "tasks:status:update": "作業を未着手・進行中の間で変更する",
  "bot_requests:read": "この接続宛ての依頼を読む",
  "documents:read": "自分のドキュメントの本文を読む",
  "bot_requests:create": "Muse担当への依頼を保存し、自分が依頼した結果を確認する",
  "documents:append": "ドキュメントとシートに追記（上書き・削除はしない）",
}
export const BOT_READ_SCOPES = ["tasks:read", "resume:read"]
export const BOT_DOCUMENT_READ_SCOPES = ["documents:read"]
export const BOT_WRITE_SCOPES = ["documents:draft:create", "tasks:status:update", "documents:append"]
export const BOT_REQUEST_SCOPES = ["bot_requests:read", "bot_requests:create"]
export const BOT_CONNECTION_LIFETIME_DAYS = [1, 7, 30, 90] as const
export type BotConnectionLifetimeDays = (typeof BOT_CONNECTION_LIFETIME_DAYS)[number]
export interface BotConsentDetails {
  clientId: string
  clientName: string
  clientDomain?: string
  redirectUri: string
  redirectHost: string
  redirectIsLoopback: boolean
  scope: string[]
  availableScopes?: string[]
  nonce: string
  expiresAt: number
}
export function availableBotConsentScopes(details: BotConsentDetails): string[] {
  const available = details.availableScopes
  if (!Array.isArray(available)) return []
  return details.scope.filter(
    scope => [...BOT_READ_SCOPES, ...BOT_DOCUMENT_READ_SCOPES, ...BOT_WRITE_SCOPES, ...BOT_REQUEST_SCOPES].includes(scope) && available.includes(scope),
  )
}
/** Cap quiet notices at this window; shorter connections use their final quarter. */
export const CONNECTION_EXPIRY_NOTICE_DAYS = 7

export function connectionExpiryPhase(connection: Pick<BotConnection, "status" | "authorized_at" | "expires_at">, now = Date.now()): "expired" | "soon" | null {
  // Only the server can declare a connection expired; device clocks may drift.
  if (connection.status === "expired") return "expired"
  if (connection.status !== "active") return null
  const expires = Date.parse(connection.expires_at)
  const lifetime = expires - Date.parse(connection.authorized_at)
  const noticeWindow = Math.min(CONNECTION_EXPIRY_NOTICE_DAYS * 86400000, lifetime / 4)
  const remaining = expires - now
  if (Number.isFinite(remaining) && remaining > 0 && remaining <= noticeWindow) return "soon"
  return null
}

export interface BotConnection {
  id: string
  client_id: string
  client_name: string | null
  redirect_host: string | null
  scopes: string[]
  authorized_at: string
  expires_at: string
  revoked_at: string | null
  status: "active" | "expired" | "revoked"
}
export function isBotRequestId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
      value,
    )
  )
}
export const BOT_BUTTON =
  "inline-flex min-h-11 items-center justify-center rounded-lg px-4 py-3 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:cursor-not-allowed disabled:opacity-50"
