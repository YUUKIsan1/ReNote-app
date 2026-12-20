import { createServerClient } from "@supabase/ssr"
import { NextResponse, type NextRequest } from "next/server"
import { isSupabaseAuthCookie } from "@/lib/auth/sign-out"
import { getSupabasePublicEnv, hasSupabasePublicEnv } from "@/lib/supabase/env"

function hasSupabaseAuthCookie(request: NextRequest, supabaseUrl: string) {
  return request.cookies
    .getAll()
    .some((cookie) => isSupabaseAuthCookie(cookie.name, supabaseUrl))
}

/**
 * Refresh cookies when needed and resolve the current user for route gates.
 *
 * Proxy runs on every protected navigation. Cookie-less requests take the
 * fast path; requests with an auth cookie verify the JWT before opening a
 * protected route.
 */
export async function updateSession(request: NextRequest) {
  let response = NextResponse.next({ request })

  if (!hasSupabasePublicEnv()) {
    console.error(
      "[supabase/proxy] NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY are missing (legacy NEXT_PUBLIC_SUPABASE_ANON_KEY also accepted)",
    )
    return { response, user: null }
  }

  const { url, anonKey } = getSupabasePublicEnv()
  if (!hasSupabaseAuthCookie(request, url)) {
    return { response, user: null }
  }

  const supabase = createServerClient(url, anonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll()
      },
      setAll(cookiesToSet) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value))
        response = NextResponse.next({ request })
        cookiesToSet.forEach(({ name, value, options }) => {
          response.cookies.set(name, value, options)
        })
      },
    },
  })

  const { data } = await supabase.auth.getClaims()

  return { response, user: data?.claims ?? null }
}
