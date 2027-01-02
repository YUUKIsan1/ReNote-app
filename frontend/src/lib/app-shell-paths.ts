import { isPublicPolicyPath } from "./public-routes.ts"

export const SHELLLESS_PATHS = ["/", "/login", "/auth", "/oauth", "/rejoin", "/~offline"]

/** AppShell（ヘッダー・ナビ）を出さないページ。 */
export function isShelllessPath(pathname: string): boolean {
  return (
    SHELLLESS_PATHS.some((p) => (p === "/" ? pathname === "/" : pathname.startsWith(p))) ||
    pathname.startsWith("/t/") || pathname.startsWith("/e/") || pathname.startsWith("/s/") || isPublicPolicyPath(pathname)
  )
}
