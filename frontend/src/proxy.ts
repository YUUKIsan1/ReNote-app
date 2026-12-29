import { NextResponse, type NextRequest } from "next/server"
import { createLoginPath, isPublicReaderPath } from "@/lib/auth/redirects"
import { isPublicPolicyPath } from "@/lib/public-routes"
import { updateSession } from "@/lib/supabase/proxy"

const PROTECTED_PATHS = [
  "/dashboard",
  "/share",
  "/memos",
  "/me",
  "/people",
  "/templates",
  "/channels",
  "/tasks",
  "/projects",
  "/calendar",
  "/documents",
  "/journal",
  "/settings",
  "/auth/update-password",
  "/oauth",
  "/posts",
]
const PUBLIC_PATHS = ["/", "/login", "/auth/callback", "/auth/sign-out", "/invite"]

function matchesPath(pathname: string, paths: string[]) {
  return paths.some((path) =>
    path === "/" ? pathname === "/" : pathname === path || pathname.startsWith(`${path}/`),
  )
}

function isPublicPath(pathname: string) {
  // Reader contract: /posts index, /p/*, /u/* are public. Compose routes stay protected.
  if (pathname === "/posts" || isPublicReaderPath(pathname)) return true
  if (pathname === "/ads.txt" || isPublicPolicyPath(pathname)) return true
  return matchesPath(pathname, PUBLIC_PATHS)
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl
  if (isPublicPath(pathname)) {
    return NextResponse.next()
  }

  const { response, user } = await updateSession(request)
  const protectedPath = matchesPath(pathname, PROTECTED_PATHS)

  if (!user && protectedPath) {
    // Never forward a single-use Google authorization code through the login URL.
    const nextPath = pathname === "/calendar/google/callback"
      ? "/settings/calendar?google_calendar=session"
      : `${pathname}${request.nextUrl.search}`
    const redirectResponse = NextResponse.redirect(new URL(createLoginPath(nextPath), request.url))

    response.cookies.getAll().forEach((cookie) => {
      redirectResponse.cookies.set(cookie.name, cookie.value, {
        domain: cookie.domain,
        path: cookie.path,
        expires: cookie.expires,
        httpOnly: cookie.httpOnly,
        secure: cookie.secure,
        sameSite: cookie.sameSite,
      })
    })

    return redirectResponse
  }

  return response
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|icon|apple-icon|manifest.webmanifest|brand/|serwist/|~offline).*)"],
}
