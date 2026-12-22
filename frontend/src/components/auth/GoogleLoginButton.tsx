"use client"

import { ActionLabel } from "@/components/common/ActionFeedback"
import { useState } from "react"
import { LogIn } from "lucide-react"
import { googleOAuthAuthorizationUrl } from "@/lib/auth/google-oauth"
import { getSafeRedirectPath } from "@/lib/auth/redirects"
import { createSupabaseBrowserClient } from "@/lib/supabase/client"
import { getSupabasePublicEnv } from "@/lib/supabase/env"

export function GoogleLoginButton({ nextPath = "/dashboard" }: { nextPath?: string }) {
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function signInWithGoogle() {
    setLoading(true)
    setError(null)

    try {
      const supabase = createSupabaseBrowserClient()
      const safeNextPath = getSafeRedirectPath(nextPath)
      const redirectUrl = new URL("/auth/callback", window.location.origin)
      redirectUrl.searchParams.set("next", safeNextPath)
      const { data, error: signInError } = await supabase.auth.signInWithOAuth({
        provider: "google",
        options: {
          redirectTo: redirectUrl.toString(),
          skipBrowserRedirect: true,
        },
      })

      if (signInError) throw signInError
      const authorizationUrl = googleOAuthAuthorizationUrl(
        data.url,
        getSupabasePublicEnv().url,
      )
      window.location.assign(authorizationUrl)
    } catch (authError) {
      setError(authError instanceof Error ? authError.message : "Googleログインに失敗しました。")
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="space-y-3">
      <button
        aria-busy={loading}
        className="action-primary w-full"
        disabled={loading}
        onClick={signInWithGoogle}
        type="button"
      >
        <ActionLabel busy={loading} pendingText="Redirecting…" icon={<LogIn className="h-4 w-4" />}>Continue with Google</ActionLabel>
      </button>
      {error && (
        <p className="rounded-lg border border-status-failed/30 bg-status-failed/10 px-3 py-2 text-xs leading-5 text-status-failed">
          {error}
        </p>
      )}
    </div>
  )
}
