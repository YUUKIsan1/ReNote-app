"use client"

import { FormEvent, useId, useState } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import { Eye, EyeOff, Mail, UserPlus } from "lucide-react"
import {
  buildPasswordResetCallbackUrl,
  passwordResetRequestMessage,
} from "@/lib/auth/password-reset"
import { getSafeRedirectPath } from "@/lib/auth/redirects"
import { createSupabaseBrowserClient } from "@/lib/supabase/client"

type AuthMode = "login" | "signup" | "reset"

interface EmailAuthFormProps {
  initialMode?: AuthMode
  nextPath?: string
}

export function EmailAuthForm({ initialMode = "login", nextPath = "/dashboard" }: EmailAuthFormProps) {
  const [mode, setMode] = useState<AuthMode>(initialMode)
  const [displayName, setDisplayName] = useState("")
  const [username, setUsername] = useState("")
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [showPassword, setShowPassword] = useState(false)
  const passwordId = useId()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const router = useRouter()
  const searchParams = useSearchParams()

  const safeNextPath = getSafeRedirectPath(nextPath)
  const isSignup = mode === "signup"
  const isReset = mode === "reset"
  const PasswordIcon = showPassword ? EyeOff : Eye

  function switchMode(nextMode: AuthMode) {
    setMode(nextMode)
    setShowPassword(false)
    setError(null)
    setMessage(null)
    if (nextMode !== "reset") {
      const params = new URLSearchParams(searchParams.toString())
      params.set("mode", nextMode)
      router.replace(`?${params.toString()}`, { scroll: false })
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setShowPassword(false)
    setLoading(true)
    setError(null)
    setMessage(null)

    try {
      const supabase = createSupabaseBrowserClient()

      if (isReset) {
        try {
          await supabase.auth.resetPasswordForEmail(email, {
            redirectTo: buildPasswordResetCallbackUrl(window.location.origin),
          })
        } catch {
          // Keep the same copy whether the email exists or Auth is unavailable.
        }
        setMessage(passwordResetRequestMessage())
        return
      }

      if (isSignup) {
        const normalizedUsername = username.trim().toLowerCase()

        if (password.length < 6) {
          setError("パスワードは6文字以上で入力してください。")
          return
        }

        if (!/^[a-z0-9_]{3,32}$/.test(normalizedUsername)) {
          setError("ユーザー名は3〜32文字の半角英数字と_で入力してください。")
          return
        }

        const redirectUrl = new URL("/auth/callback", window.location.origin)
        redirectUrl.searchParams.set("next", safeNextPath)
        const { data, error: signUpError } = await supabase.auth.signUp({
          email,
          password,
          options: {
            data: {
              full_name: displayName.trim(),
              username: normalizedUsername,
            },
            emailRedirectTo: redirectUrl.toString(),
          },
        })

        if (signUpError) {
          setError(signUpError.message)
          return
        }

        if (data.session) {
          window.location.assign(safeNextPath)
          return
        }

        setMessage("確認メールを送信しました。メール内のリンクから登録を完了してください。")
        return
      }

      const { error: signInError } = await supabase.auth.signInWithPassword({
        email,
        password,
      })

      if (signInError) {
        setError(
          signInError.code === "invalid_credentials"
            ? "メールアドレスまたはパスワードが正しくありません。"
            : signInError.message,
        )
        return
      }

      window.location.assign(safeNextPath)
    } catch (authError) {
      setError(authError instanceof Error ? authError.message : "認証処理に失敗しました。")
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 rounded-lg border border-border-default bg-primary p-1">
        {[
          ["login", "ログイン"],
          ["signup", "初めての方"],
        ].map(([value, label]) => {
          const active = value === "login" ? mode === "login" || mode === "reset" : mode === value

          return (
            <button
              aria-pressed={active}
              className={`h-9 rounded-md text-sm font-semibold transition-colors ${
                active
                  ? "bg-sidebar-active text-text-primary"
                  : "text-text-muted hover:text-text-primary"
              }`}
              key={value}
              onClick={() => switchMode(value as AuthMode)}
              type="button"
            >
              {label}
            </button>
          )
        })}
      </div>

      <form className="grid gap-4" onSubmit={handleSubmit}>
        {isSignup && (
          <>
            <label className="grid gap-2">
              <span className="text-sm font-semibold text-text-primary">表示名</span>
              <input
                autoComplete="name"
                className="h-11 rounded-lg border border-border-default bg-primary px-4 text-sm text-text-primary outline-none transition-colors placeholder:text-text-muted focus:border-brand/60"
                onChange={(event) => setDisplayName(event.target.value)}
                placeholder="例: Yuki"
                required
                type="text"
                value={displayName}
              />
            </label>

            <label className="grid gap-2">
              <span className="text-sm font-semibold text-text-primary">ユーザー名</span>
              <input
                autoComplete="username"
                className="h-11 rounded-lg border border-border-default bg-primary px-4 text-sm text-text-primary outline-none transition-colors placeholder:text-text-muted focus:border-brand/60"
                maxLength={32}
                minLength={3}
                onChange={(event) => setUsername(event.target.value)}
                pattern="[a-z0-9_]{3,32}"
                placeholder="例: yuki_renote"
                required
                type="text"
                value={username}
              />
              <span className="text-xs leading-5 text-text-muted">
                Peopleの検索と申請に使われます。半角英数字と_のみ使えます。
              </span>
            </label>
          </>
        )}

        <label className="grid gap-2">
          <span className="text-sm font-semibold text-text-primary">メールアドレス</span>
          <input
            autoComplete="email"
            className="h-11 rounded-lg border border-border-default bg-primary px-4 text-sm text-text-primary outline-none transition-colors placeholder:text-text-muted focus:border-brand/60"
            onChange={(event) => setEmail(event.target.value)}
            placeholder="you@example.com"
            required
            type="email"
            value={email}
          />
        </label>

        {!isReset && (
          <div className="grid gap-2">
            <label className="text-sm font-semibold text-text-primary" htmlFor={passwordId}>
              パスワード
            </label>
            <div className="relative">
              <input
                autoCapitalize="none"
                autoComplete={isSignup ? "new-password" : "current-password"}
                autoCorrect="off"
                className="h-11 w-full rounded-lg border border-border-default bg-primary pl-4 pr-12 text-sm text-text-primary outline-none transition-colors placeholder:text-text-muted focus:border-brand/60 [&::-ms-reveal]:hidden"
                id={passwordId}
                minLength={6}
                onChange={(event) => setPassword(event.target.value)}
                placeholder={isSignup ? "6文字以上" : "パスワード"}
                required
                spellCheck={false}
                type={showPassword ? "text" : "password"}
                value={password}
              />
              <button
                aria-controls={passwordId}
                aria-label={showPassword ? "パスワードを隠す" : "パスワードを表示"}
                className="absolute inset-y-0 right-0 grid w-11 place-items-center rounded-lg text-text-secondary transition-colors hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60"
                onClick={() => setShowPassword(visible => !visible)}
                onMouseDown={event => event.preventDefault()}
                type="button"
              >
                <PasswordIcon aria-hidden className="h-5 w-5" />
              </button>
            </div>
          </div>
        )}

        {error && (
          <p className="rounded-lg border border-status-failed/30 bg-status-failed/10 px-3 py-2 text-xs leading-5 text-status-failed">
            {error}
          </p>
        )}

        {error && !isSignup && !isReset && (
          <button
            className="justify-self-start text-sm font-semibold text-brand transition-colors hover:text-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
            onClick={() => switchMode("signup")}
            type="button"
          >
            アカウントがない、または退会済みの場合は新規登録へ
          </button>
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
          {isSignup ? <UserPlus className="h-4 w-4" /> : <Mail className="h-4 w-4" />}
          {loading ? "処理中..." : isSignup ? "アカウントを作成" : isReset ? "再設定メールを送る" : "ログインする"}
        </button>
      </form>

      {!isSignup && (
        <button
          className="text-sm font-semibold text-text-secondary transition-colors hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
          onClick={() => switchMode(isReset ? "login" : "reset")}
          type="button"
        >
          {isReset ? "ログインに戻る" : "パスワードを忘れた"}
        </button>
      )}
    </div>
  )
}
