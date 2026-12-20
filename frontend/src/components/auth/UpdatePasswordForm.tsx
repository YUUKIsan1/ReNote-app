"use client"

import { FormEvent, useState } from "react"
import { LockKeyhole } from "lucide-react"
import { validateNewPassword } from "@/lib/auth/password-reset"
import { createSupabaseBrowserClient } from "@/lib/supabase/client"

type UpdatePasswordFormProps = {
  submitLabel: string
  successRedirect?: string
}

export function UpdatePasswordForm({
  submitLabel,
  successRedirect,
}: UpdatePasswordFormProps) {
  const [password, setPassword] = useState("")
  const [confirmation, setConfirmation] = useState("")
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setLoading(true)
    setError(null)
    setMessage(null)

    const validationError = validateNewPassword(password, confirmation)
    if (validationError) {
      setError(validationError)
      setLoading(false)
      return
    }

    try {
      const supabase = createSupabaseBrowserClient()
      const { error: updateError } = await supabase.auth.updateUser({ password })

      if (updateError) {
        setError("パスワードを更新できませんでした。もう一度お試しください。")
        return
      }

      if (successRedirect) {
        window.location.assign(successRedirect)
        return
      }

      setPassword("")
      setConfirmation("")
      setMessage("パスワードを更新しました。")
    } catch {
      setError("パスワードを更新できませんでした。もう一度お試しください。")
    } finally {
      setLoading(false)
    }
  }

  return (
    <form className="grid gap-4" onSubmit={handleSubmit}>
      <label className="grid gap-2">
        <span className="text-sm font-semibold text-text-primary">新しいパスワード</span>
        <input
          autoComplete="new-password"
          className="h-11 rounded-lg border border-border-default bg-primary px-4 text-sm text-text-primary outline-none transition-colors placeholder:text-text-muted focus:border-brand/60"
          minLength={6}
          onChange={(event) => setPassword(event.target.value)}
          placeholder="6文字以上"
          required
          type="password"
          value={password}
        />
      </label>

      <label className="grid gap-2">
        <span className="text-sm font-semibold text-text-primary">新しいパスワード（確認）</span>
        <input
          autoComplete="new-password"
          className="h-11 rounded-lg border border-border-default bg-primary px-4 text-sm text-text-primary outline-none transition-colors placeholder:text-text-muted focus:border-brand/60"
          minLength={6}
          onChange={(event) => setConfirmation(event.target.value)}
          placeholder="もう一度入力"
          required
          type="password"
          value={confirmation}
        />
      </label>

      {error && (
        <p className="rounded-lg border border-status-failed/30 bg-status-failed/10 px-3 py-2 text-xs leading-5 text-status-failed">
          {error}
        </p>
      )}

      {message && (
        <p className="rounded-lg border border-status-approved/30 bg-status-approved/10 px-3 py-2 text-xs leading-5 text-status-approved">
          {message}
        </p>
      )}

      <button
        className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-brand px-4 text-sm font-semibold text-brand-foreground transition-colors hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-60"
        disabled={loading}
        type="submit"
      >
        <LockKeyhole className="h-4 w-4" />
        {loading ? "更新中..." : submitLabel}
      </button>
    </form>
  )
}
