import { NextResponse, type NextRequest } from "next/server"
import { readPublicEvent } from "@/lib/api/public-event"
import { createLoginPath, isPublicReaderPath } from "@/lib/auth/redirects"
import { isPublicPolicyPath } from "@/lib/public-routes"
import { updateSession } from "@/lib/supabase/proxy"

const PROTECTED_PATHS = [
  "/dashboard",
  "/memos",
  "/me",
  "/people",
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
  // The root loading boundary streams a 200 before the page can call notFound().
  // Resolve direct document requests before streaming. RSC navigation uses the page.
  if (pathname.startsWith("/e/") && !request.headers.has("rsc")) {
    const event = await readPublicEvent(pathname.slice(3))
    if (!event) {
      return new NextResponse("イベントが見つかりません。リンクが間違っているか、公開が停止されています。", {
        status: 404,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "private, no-store",
          "X-Robots-Tag": "noindex",
        },
      })
    }
  }
  if (isPublicPath(pathname)) {
    return NextResponse.next()
  }

  const { response, user } = await updateSession(request)
  const protectedPath = matchesPath(pathname, PROTECTED_PATHS)

  if (!user && protectedPath) {
    // Never forward a single-use Google authorization code through the login URL.
    const nextPath = pathname === "/calendar/google/callback"
      ? "/calendar?google_calendar=session"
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
