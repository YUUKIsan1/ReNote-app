import { NextResponse } from "next/server"
import { getSafeRedirectPath } from "@/lib/auth/redirects"
import { isPasswordRecoveryCallback, PASSWORD_RESET_PATH } from "@/lib/auth/password-reset"
import { createSupabaseServerClient } from "@/lib/supabase/server"

export async function GET(request: Request) {
  const { origin, searchParams } = new URL(request.url)
  const code = searchParams.get("code")
  const requestedNext = getSafeRedirectPath(searchParams.get("next"))
  const recovery =
    isPasswordRecoveryCallback(searchParams.get("type")) || requestedNext === PASSWORD_RESET_PATH
  const nextPath = recovery ? PASSWORD_RESET_PATH : requestedNext
  const failedError = recovery ? "reset" : "callback"

  if (code) {
    const supabase = await createSupabaseServerClient()
    const { error } = await supabase.auth.exchangeCodeForSession(code)

    if (error) {
      const loginUrl = new URL("/login", origin)
      if (failedError !== "reset") {
        loginUrl.searchParams.set("next", nextPath)
      }
      loginUrl.searchParams.set("error", failedError)
      return NextResponse.redirect(loginUrl)
    }
  }

  return NextResponse.redirect(`${origin}${nextPath}`)
}
