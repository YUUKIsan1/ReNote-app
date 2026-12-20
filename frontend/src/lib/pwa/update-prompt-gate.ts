import { isShelllessPath } from "../app-shell-paths.ts"
import { isPublicReaderPath } from "../auth/redirects.ts"

export type UpdatePromptAuthState = "loading" | "signed_in" | "signed_out"

// 招待リンクはログイン前に開かれる公開面として扱う。
const PUBLIC_ENTRY_PREFIXES = ["/invite", "/channel-invites", "/project-invites", "/calendar-list-invites"]

function isPublicEntryPath(pathname: string) {
  return PUBLIC_ENTRY_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`))
}

/** アプリ画面（ログイン後の AppShell 配下）かどうか。LP・認証画面・規約・公開 Post / プロフィール・招待は含まない。 */
export function isAppSurfacePath(pathname: string): boolean {
  if (!pathname) return false
  return !isShelllessPath(pathname) && !isPublicReaderPath(pathname) && !isPublicEntryPath(pathname)
}

/**
 * 「新しいバージョンがあります」を出してよいか。
 * セッション確認中（loading）は出さない（ログアウト状態で一瞬出るのを防ぐ）。
 */
export function canShowUpdatePrompt(pathname: string | null | undefined, auth: UpdatePromptAuthState): boolean {
  return auth === "signed_in" && isAppSurfacePath(pathname ?? "")
}

/** 表示要求を、出せる画面かつ他のモーダルが閉じたときにだけ実際の表示へ進める。 */
export function shouldPresentUpdatePrompt(input: {
  requested: boolean
  allowed: boolean
  blockingModal: boolean
}): boolean {
  return input.requested && input.allowed && !input.blockingModal
}
