"use client"

import { useState } from "react"
import { rejoinAccount } from "@/lib/api/me"
import { signOutAndRedirect } from "@/lib/auth/sign-out-client"
import { userFacingApiError } from "@/lib/api/client"

export function RejoinPanel({ nextPath }: { nextPath: string }) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const rejoin = async () => {
    setPending(true)
    setError(null)
    try {
      await rejoinAccount()
      window.location.replace(nextPath)
    } catch (err) {
      setError(userFacingApiError(err, "アカウントを作り直せませんでした。もう一度お試しください。"))
      setPending(false)
    }
  }

  const backToLogin = async () => {
    setPending(true)
    await signOutAndRedirect("/login", { redirectOnFailure: true })
  }

  return (
    <div>
      {error && (
        <p className="mb-5 rounded-lg border border-status-failed/30 bg-status-failed/10 px-4 py-3 text-sm text-status-failed">
          {error}
        </p>
      )}

      <div className="grid gap-3">
        <button
          className="inline-flex h-12 items-center justify-center rounded-xl bg-brand px-4 text-sm font-semibold text-brand-foreground transition-colors hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 disabled:cursor-not-allowed disabled:opacity-60"
          disabled={pending}
          onClick={rejoin}
          type="button"
        >
          アカウントを作り直す
        </button>
        <button
          className="inline-flex h-12 items-center justify-center rounded-xl border border-border-default bg-card px-4 text-sm font-semibold text-text-secondary transition-colors hover:border-text-muted hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 disabled:cursor-not-allowed disabled:opacity-60"
          disabled={pending}
          onClick={backToLogin}
          type="button"
        >
          ログアウトしてログイン画面へ
        </button>
      </div>
    </div>
  )
}
