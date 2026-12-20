// Sentry（無料の Developer プランのみ）。DSN が空・未設定なら一切動かさない。

/** DSN から送信先の origin（CSP の connect-src 用）を取り出す。形式が不正なら ""（＝無効）。 */
export function sentryIngestOrigin(dsn: string | undefined | null): string {
  const value = dsn?.trim()
  if (!value) return ""
  try {
    const url = new URL(value)
    if (url.protocol !== "https:" || !url.username || !/^\/\d+$/.test(url.pathname)) return ""
    return url.origin
  } catch {
    return ""
  }
}

/** DSN が使える形のときだけ true。 */
export function isSentryConfigured(dsn: string | undefined | null): boolean {
  return sentryIngestOrigin(dsn) !== ""
}

/** 無料枠を守る初期化オプション（個人情報を送らない・Replay なし・トレースなし）。 */
export const SENTRY_SAFE_OPTIONS = {
  sendDefaultPii: false,
  tracesSampleRate: 0,
  maxBreadcrumbs: 20,
  attachStacktrace: true,
} as const
