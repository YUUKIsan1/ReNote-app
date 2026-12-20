"use client"
import Link from "next/link"
import { useEffect, useState, type ReactNode } from "react"
import { createSupabaseBrowserClient } from "@/lib/supabase/client"
import { readFreshBrowserSessionUserId } from "@/lib/api/client"
import { withTimeout } from "@/lib/async/with-timeout"
import { createLoginPath } from "@/lib/auth/redirects"
import { signOutAndRedirect } from "@/lib/auth/sign-out-client"
import { BOT_BUTTON } from "@/lib/bot/contracts"

export function BotAccountGate({
  children,
  confirmAccount = false,
  returnTo = "/settings/bots",
}: {
  children: (owner: string) => ReactNode
  confirmAccount?: boolean
  returnTo?: string
}) {
  const [owner, setOwner] = useState<string | null | undefined>(undefined)
  useEffect(() => {
    let active = true
    let receivedAuthState = false
    const supabase = createSupabaseBrowserClient()
    const { data } = supabase.auth.onAuthStateChange((_event, session) => {
      if (active) {
        receivedAuthState = true
        setOwner(session?.user.id ?? null)
      }
    })
    void readFreshBrowserSessionUserId().then((value) => {
      if (active && !receivedAuthState) setOwner(value)
    })
    return () => {
      active = false
      data.subscription.unsubscribe()
    }
  }, [])
  if (owner === undefined)
    return (
      <p role="status" className="p-6 text-sm text-text-secondary">
        ログイン状態を確認しています…
      </p>
    )
  if (!owner)
    return (
      <p role="alert" className="p-6 text-sm text-text-secondary">
        ログイン状態を確認できません。
        <Link href={`${createLoginPath(returnTo)}&mode=login`} className="underline">
          ログインする
        </Link>
      </p>
    )
  return (
    <VerifiedAccount key={owner} owner={owner} confirmAccount={confirmAccount}>
      {children(owner)}
    </VerifiedAccount>
  )
}

function VerifiedAccount({ owner, confirmAccount, children }: {
  owner: string
  confirmAccount: boolean
  children: ReactNode
}) {
  const [email, setEmail] = useState<string | null>(null)
  const [error, setError] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [confirmed, setConfirmed] = useState(false)
  const [switching, setSwitching] = useState(false)
  const [switchError, setSwitchError] = useState(false)

  useEffect(() => {
    let active = true
    void withTimeout(
      createSupabaseBrowserClient().auth.getUser(),
      8000,
      "Account verification timed out",
    ).then(({ data, error }) => {
      if (error || data.user?.id !== owner || !data.user.email?.trim()) {
        throw new Error("Account verification failed")
      }
      if (active) setEmail(data.user.email.trim())
    }).catch(() => {
      if (active) setError(true)
    })
    return () => { active = false }
  }, [owner, attempt])

  async function switchAccount() {
    if (switching) return
    setSwitching(true)
    setSwitchError(false)
    setConfirmed(false)
    try {
      await signOutAndRedirect(`${createLoginPath("/settings/bots")}&mode=login`)
    } catch {
      setSwitchError(true)
      setSwitching(false)
    }
  }
  const Heading = confirmAccount && !confirmed ? "h1" : "h2"

  return (
    <div className="space-y-6">
      <div className={confirmAccount ? "mx-auto w-full max-w-xl px-4 pt-8 sm:pt-12" : undefined}>
        <section aria-label="ReNoteアカウント" aria-busy={!email && !error} className="space-y-4 rounded-xl border border-border-default bg-card p-5">
          <Heading className="text-sm font-semibold text-text-secondary">
            {confirmAccount ? "接続するReNoteアカウント" : "現在のReNoteアカウント"}
          </Heading>
          {email ? (
            <p className="break-all text-base font-semibold">{email}</p>
          ) : error ? (
            <div role="alert" className="space-y-3">
              <p className="text-sm leading-6">アカウントを確認できませんでした。再試行してください。</p>
              <button type="button" className={`${BOT_BUTTON} border border-border-default hover:bg-hover`} onClick={() => {
                setError(false)
                setAttempt(value => value + 1)
              }}>再試行</button>
            </div>
          ) : (
            <p role="status" className="text-sm text-text-secondary">接続するアカウントを確認しています…</p>
          )}
          {confirmAccount && email && !confirmed && !switching && (
            <button type="button" className={`${BOT_BUTTON} w-full bg-brand text-brand-foreground hover:bg-brand-hover`} onClick={() => setConfirmed(true)}>
              このアカウントで続ける
            </button>
          )}
          <p className="text-sm leading-6 text-text-secondary">
            接続名を変えてもアカウントは変わりません。切り替え後は、接続元のアプリから新しく接続を始めてください。
          </p>
          <button type="button" disabled={switching} className={`${BOT_BUTTON} w-full border border-border-default hover:bg-hover`} onClick={() => void switchAccount()}>
            {switching ? "アカウントを切り替えています…" : "別のアカウントに切り替える"}
          </button>
          {switchError && <p role="alert" className="text-sm leading-6">アカウントを切り替えられませんでした。再試行してください。</p>}
        </section>
      </div>
      {email && !switching && (!confirmAccount || confirmed) && children}
    </div>
  )
}
