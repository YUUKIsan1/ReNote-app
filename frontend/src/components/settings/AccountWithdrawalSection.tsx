"use client"

import { ActionLabel } from "@/components/common/ActionFeedback"
import { AlertTriangle, Trash2, X } from "lucide-react"
import { useState } from "react"
import { signOutAndRedirect } from "@/lib/auth/sign-out-client"
import { deleteAccount } from "@/lib/api/me"

const CONFIRMATION_WORD = "退会"

export function AccountWithdrawalSection() {
  const [open, setOpen] = useState(false)
  const [confirmation, setConfirmation] = useState("")
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const canWithdraw = confirmation === CONFIRMATION_WORD && !submitting

  function close() {
    if (submitting) return
    setOpen(false)
    setConfirmation("")
    setError(null)
  }

  async function withdraw() {
    if (!canWithdraw) return

    setSubmitting(true)
    setError(null)
    try {
      await deleteAccount()
      await signOutAndRedirect("/login?withdrawn=1", { redirectOnFailure: true })
    } catch (reason: unknown) {
      console.error("[settings] failed to withdraw account", reason)
      setError("退会処理を完了できませんでした。時間をおいて、もう一度お試しください。")
      setSubmitting(false)
    }
  }

  return (
    <section className="scroll-mt-28 rounded-xl border border-status-failed/30 bg-card p-5" id="settings-account-withdrawal">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-status-failed">ACCOUNT WITHDRAWAL</p>
          <h2 className="mt-2 text-base font-semibold text-text-primary">ReNoteを退会する</h2>
          <p className="mt-2 max-w-xl text-sm leading-6 text-text-secondary">
            ReNote内のプロフィール、記録、公開ページを削除します。再開したい場合は、同じGoogleまたはメールでログインすると新しいアカウントとして始められます。
          </p>
        </div>
        <button
          className="action-danger shrink-0"
          onClick={() => setOpen(true)}
          type="button"
        >
          <Trash2 aria-hidden className="h-4 w-4" />
          退会手続きへ
        </button>
      </div>

      {open && (
        <div className="fixed inset-0 z-[120] grid place-items-center bg-black/60 p-4" onClick={close} role="presentation">
          <section aria-describedby="account-withdrawal-description" aria-labelledby="account-withdrawal-title" aria-modal="true" className="w-full max-w-md rounded-2xl border border-border-default bg-card p-5 shadow-2xl sm:p-6" onClick={(event) => event.stopPropagation()} role="dialog">
            <div className="flex items-start justify-between gap-4">
              <span className="grid h-10 w-10 place-items-center rounded-xl bg-status-failed/10 text-status-failed"><AlertTriangle aria-hidden className="h-5 w-5" /></span>
              <button aria-label="退会確認を閉じる" className="action-icon" disabled={submitting} onClick={close} type="button"><X aria-hidden className="h-4 w-4" /></button>
            </div>
            <h3 className="mt-5 text-lg font-semibold text-text-primary" id="account-withdrawal-title">本当に退会しますか？</h3>
            <p className="mt-2 text-sm leading-6 text-text-secondary" id="account-withdrawal-description">
              ReNote内のデータは削除され、元に戻せません。再開時は新しいReNoteアカウントとして始まります。
            </p>
            <label className="mt-5 block">
              <span className="text-sm font-semibold text-text-primary">確認のため「{CONFIRMATION_WORD}」と入力</span>
              <input
                autoComplete="off"
                className="mt-2 h-11 w-full rounded-lg border border-border-default bg-primary px-3 text-sm text-text-primary outline-none placeholder:text-text-muted focus:border-status-failed/60 focus:ring-2 focus:ring-status-failed/20"
                disabled={submitting}
                onChange={(event) => setConfirmation(event.target.value)}
                placeholder={CONFIRMATION_WORD}
                value={confirmation}
              />
            </label>
            {error && <p className="mt-3 text-sm text-status-failed" role="alert">{error}</p>}
            <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button className="action-secondary" disabled={submitting} onClick={close} type="button">キャンセル</button>
              <button aria-busy={submitting} className="action-danger" disabled={!canWithdraw} onClick={() => void withdraw()} type="button">
                <ActionLabel busy={submitting} pendingText="退会処理中…" icon={<Trash2 aria-hidden className="h-4 w-4" />}>退会する</ActionLabel>
              </button>
            </div>
          </section>
        </div>
      )}
    </section>
  )
}
