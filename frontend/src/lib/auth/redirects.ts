const DEFAULT_AUTH_REDIRECT = "/dashboard"
const REDIRECT_BASE_URL = "http://localhost"

export function getSafeRedirectPath(value: string | null | undefined): string {
  if (!value || !value.startsWith("/") || value.startsWith("//")) return DEFAULT_AUTH_REDIRECT
  if (value.includes("\\")) return DEFAULT_AUTH_REDIRECT

  try {
    const decodedValue = decodeURIComponent(value)
    if (decodedValue.includes("\\") || decodedValue.startsWith("//")) {
      return DEFAULT_AUTH_REDIRECT
    }

    const url = new URL(value, REDIRECT_BASE_URL)
    if (url.origin === REDIRECT_BASE_URL) {
      if (/^\/share(?:\/|$)/.test(url.pathname)) return "/share"
      return `${url.pathname}${url.search}`
    }
  } catch {
    return DEFAULT_AUTH_REDIRECT
  }

  return DEFAULT_AUTH_REDIRECT
}

export function createLoginPath(nextPath: string) {
  const safePath = getSafeRedirectPath(nextPath)
  const params = new URLSearchParams({ next: safePath })

  return `/login?${params.toString()}`
}

export function createRejoinPath(nextPath: string) {
  const safePath = getSafeRedirectPath(nextPath)
  const params = new URLSearchParams({ next: safePath })

  return `/rejoin?${params.toString()}`
}

/** Public reader surfaces that stay reachable without auth (Phase 1 contract). */
export function isPublicReaderPath(pathname: string) {
  return (
    pathname === "/posts" ||
    pathname.startsWith("/t/") || pathname.startsWith("/e/") || pathname.startsWith("/s/") ||
    pathname.startsWith("/p/") ||
    pathname === "/p" ||
    pathname.startsWith("/u/") ||
    pathname === "/u"
  )
}

/**
 * After guest register/login from public Post marketing surfaces,
 * return to the post they were on (or the posts feed) — never the HP `/`.
 */
export function guestRegisterReturnPath(pathname: string) {
  if (pathname.startsWith("/t/") || pathname.startsWith("/e/") || pathname.startsWith("/s/") || pathname.startsWith("/p/") || pathname.startsWith("/u/")) return pathname
  if (pathname === "/posts" || pathname.startsWith("/posts/")) return pathname
  if (isPublicReaderPath(pathname)) return "/posts"
  return "/posts"
}
