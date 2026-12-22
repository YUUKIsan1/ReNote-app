"use client"

import { ActionLabel } from "@/components/common/ActionFeedback"
import { useState } from "react"
import { rejoinAccount } from "@/lib/api/me"
import { signOutAndRedirect } from "@/lib/auth/sign-out-client"
import { userFacingApiError } from "@/lib/api/client"

export function RejoinPanel({ nextPath }: { nextPath: string }) {
  const [pendingAction, setPendingAction] = useState<"rejoin" | "logout" | null>(null)
  const pending = pendingAction !== null
  const [error, setError] = useState<string | null>(null)

  const rejoin = async () => {
    setPendingAction("rejoin")
    setError(null)
    try {
      await rejoinAccount()
      window.location.replace(nextPath)
    } catch (err) {
      setError(userFacingApiError(err, "アカウントを作り直せませんでした。もう一度お試しください。"))
      setPendingAction(null)
    }
  }

  const backToLogin = async () => {
    setPendingAction("logout")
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
          aria-busy={pendingAction === "rejoin"}
          className="action-primary"
          disabled={pending}
          onClick={rejoin}
          type="button"
        >
          <ActionLabel busy={pendingAction === "rejoin"} pendingText="作成中…">アカウントを作り直す</ActionLabel>
        </button>
        <button
          aria-busy={pendingAction === "logout"}
          className="action-secondary"
          disabled={pending}
          onClick={backToLogin}
          type="button"
        >
          <ActionLabel busy={pendingAction === "logout"} pendingText="処理中…">ログアウトしてログイン画面へ</ActionLabel>
        </button>
      </div>
    </div>
  )
}
