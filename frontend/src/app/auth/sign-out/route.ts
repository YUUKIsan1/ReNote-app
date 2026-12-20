import { createServerClient } from "@supabase/ssr"
import { cookies } from "next/headers"
import { NextResponse } from "next/server"
import {
  getExpiredSupabaseAuthCookieInit,
  isSupabaseAuthCookie,
  SIGN_OUT_REDIRECT_PATH,
} from "@/lib/auth/sign-out"
import { getSupabasePublicEnv } from "@/lib/supabase/env"

export async function POST() {
  const cookieStore = await cookies()
  const { url: supabaseUrl, anonKey: supabaseAnonKey } = getSupabasePublicEnv()
  const authCookieNames = cookieStore
    .getAll()
    .filter(({ name }) => isSupabaseAuthCookie(name, supabaseUrl))
    .map(({ name }) => name)

  const response = NextResponse.json(
    { redirectTo: SIGN_OUT_REDIRECT_PATH },
    { headers: { "Cache-Control": "no-store" } },
  )

  if (supabaseUrl && supabaseAnonKey) {
    const supabase = createServerClient(supabaseUrl, supabaseAnonKey, {
      cookies: {
        getAll() {
          return cookieStore.getAll()
        },
        setAll(cookiesToSet, cacheHeaders) {
          cookiesToSet.forEach(({ name, value, options }) => {
            response.cookies.set({ name, value, ...options })
          })

          Object.entries(cacheHeaders).forEach(([key, value]) => {
            response.headers.set(key, value)
          })
        },
      },
    })

    const { error } = await supabase.auth.signOut({ scope: "local" })

    if (error) {
      console.warn("[auth] Supabase sign-out failed; clearing local auth cookies", error)
    }
  }

  const expiredCookieInit = getExpiredSupabaseAuthCookieInit()

  authCookieNames.forEach((name) => {
    response.cookies.set({
      name,
      value: "",
      ...expiredCookieInit,
    })
  })

  return response
}
