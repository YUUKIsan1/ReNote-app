"use client"

import { Bell, Check, ChevronLeft, ChevronRight, Loader2, UserRound } from "lucide-react"
import { useRouter } from "next/navigation"
import { useEffect, useMemo, useState } from "react"
import { ReNoteMark } from "@/components/layout/ReNoteMark"
import { completeOnboarding, fetchOnboarding, type OnboardingUser, type SocialLinks } from "@/lib/api/onboarding"
import { suggestedUsername } from "@/lib/onboarding/username-suggestion"
import { AvatarPicker } from "@/components/profile/AvatarPicker"
import { notifyProfileUpdated } from "@/lib/profile/events"

const STEPS = ["プロフィール", "名前", "通知", "SNS", "ようこそ"] as const
const USERNAME_PATTERN = /^[a-z0-9_]{3,32}$/

export function OnboardingGate({
  children,
  enabled = true,
}: {
  children: React.ReactNode
  enabled?: boolean
}) {
  const router = useRouter()
  const [initialUser, setInitialUser] = useState<OnboardingUser | null>(null)

  useEffect(() => {
    let active = true

    if (!enabled) return

    fetchOnboarding()
      .then((state) => {
        if (!active || state.completed) return
        setInitialUser(state.user)
      })
      .catch((error: unknown) => {
        // Do not make the whole application inaccessible when the API is temporarily unavailable.
        console.warn("[onboarding] failed to load onboarding state", error)
      })

    return () => {
      active = false
    }
  }, [enabled])

  return (
    <>
      {children}
      {initialUser && (
        <OnboardingDialog
          initialUser={initialUser}
          onCompleted={() => setInitialUser(null)}
          onDismiss={() => {
            setInitialUser(null)
            router.push("/dashboard")
          }}
        />
      )}
    </>
  )
}

function OnboardingDialog({
  initialUser,
  onCompleted,
  onDismiss,
}: {
  initialUser: OnboardingUser
  onCompleted: () => void
  onDismiss: () => void
}) {
  const [step, setStep] = useState(0)
  const [avatarUrl, setAvatarUrl] = useState(initialUser.avatar_url)
  // Identity fields start blank on purpose: the provisioned defaults are
  // derived from the sign-up email and are not a chosen name.
  const [displayName, setDisplayName] = useState("")
  const [username, setUsername] = useState("")
  const [usernameEdited, setUsernameEdited] = useState(false)
  const [notificationsEnabled, setNotificationsEnabled] = useState(initialUser.notifications_enabled)
  const [socialLinks, setSocialLinks] = useState<SocialLinks>(initialUser.social_links)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const normalizedUsername = username.trim().toLowerCase()
  const canContinue = useMemo(() => {
    if (step === 1) return displayName.trim().length > 0 && USERNAME_PATTERN.test(normalizedUsername)
    return true
  }, [displayName, normalizedUsername, step])

  function next() {
    if (!canContinue) return
    setError(null)
    setStep((current) => Math.min(current + 1, STEPS.length - 1))
  }

  async function finish() {
    if (saving || !canContinue) return
    setSaving(true)
    setError(null)

    try {
      await completeOnboarding({
        avatar_url: avatarUrl.trim(),
        display_name: displayName.trim(),
        username: normalizedUsername,
        notifications_enabled: notificationsEnabled,
        social_links: socialLinks,
      })
      notifyProfileUpdated()
      onCompleted()
    } catch (reason: unknown) {
      console.error("[onboarding] failed to complete", reason)
      setError("保存できませんでした。入力内容を確認して、もう一度お試しください。")
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 z-[120] overflow-y-auto bg-primary px-4 py-6 text-text-primary sm:px-6 sm:py-10">
      <main aria-labelledby="onboarding-title" className="mx-auto flex min-h-full w-full max-w-2xl flex-col justify-center" role="dialog" aria-modal="true">
        <section className="rounded-2xl border border-border-default bg-card p-5 shadow-xl shadow-black/20 sm:p-8">
          <header>
            <div className="flex items-center justify-between gap-4">
              <button
                aria-label="あとで設定してホームに戻る"
                className="rounded-lg transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 disabled:cursor-not-allowed disabled:opacity-40"
                disabled={saving}
                onClick={onDismiss}
                title="あとで設定してホームに戻る"
                type="button"
              >
                <ReNoteMark className="h-10 w-10" />
              </button>
              <p className="text-xs font-semibold tabular-nums text-text-muted">{step + 1} / {STEPS.length}</p>
            </div>
            <ol aria-label="初回設定の進行状況" className="mt-6 grid grid-cols-5 gap-2">
              {STEPS.map((label, index) => (
                <li className="min-w-0" key={label}>
                  <span className={`block h-1 rounded-full ${index <= step ? "bg-brand" : "bg-border-default"}`} />
                  <span className={`mt-2 block truncate text-center text-[10px] font-medium ${index === step ? "text-text-primary" : "text-text-muted"}`}>{label}</span>
                </li>
              ))}
            </ol>
          </header>

          <div className="mt-8">
            {step === 0 && <AvatarStep avatarUrl={avatarUrl} onChange={setAvatarUrl} />}
            {step === 1 && (
              <IdentityStep
                displayName={displayName}
                onDisplayNameChange={(value) => {
                  setDisplayName(value)
                  if (!usernameEdited) setUsername(suggestedUsername(value))
                }}
                onUsernameChange={(value) => {
                  setUsernameEdited(true)
                  setUsername(value)
                }}
                username={username}
              />
            )}
            {step === 2 && <NotificationsStep enabled={notificationsEnabled} onChange={setNotificationsEnabled} />}
            {step === 3 && <SocialLinksStep links={socialLinks} onChange={setSocialLinks} />}
            {step === 4 && <WelcomeStep displayName={displayName} username={normalizedUsername} />}
          </div>

          {error && <p className="mt-6 rounded-lg border border-status-failed/30 bg-status-failed/10 px-4 py-3 text-sm leading-6 text-status-failed" role="alert">{error}</p>}

          <footer className="mt-8 flex items-center justify-between gap-3 border-t border-border-default pt-5">
            <button
              className="inline-flex h-10 items-center gap-1.5 rounded-lg px-3 text-sm font-semibold text-text-secondary transition-colors hover:bg-hover hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-0"
              disabled={step === 0 || saving}
              onClick={() => {
                setError(null)
                setStep((current) => Math.max(current - 1, 0))
              }}
              type="button"
            >
              <ChevronLeft aria-hidden className="h-4 w-4" />
              戻る
            </button>
            {step < STEPS.length - 1 ? (
              <button
                className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-brand px-4 text-sm font-semibold text-brand-foreground transition-colors hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-40"
                disabled={!canContinue}
                onClick={next}
                type="button"
              >
                次へ
                <ChevronRight aria-hidden className="h-4 w-4" />
              </button>
            ) : (
              <button
                className="inline-flex h-10 items-center gap-2 rounded-lg bg-brand px-4 text-sm font-semibold text-brand-foreground transition-colors hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-40"
                disabled={saving}
                onClick={() => void finish()}
                type="button"
              >
                {saving ? <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> : <Check aria-hidden className="h-4 w-4" />}
                {saving ? "はじめる準備中…" : "ReNoteをはじめる"}
              </button>
            )}
          </footer>
        </section>
      </main>
    </div>
  )
}

function AvatarStep({ avatarUrl, onChange }: { avatarUrl: string; onChange: (value: string) => void }) {
  return (
    <section>
      <p className="text-xs font-semibold uppercase tracking-wider text-text-muted">プロフィール</p>
      <h1 className="mt-3 text-2xl font-semibold tracking-tight text-text-primary" id="onboarding-title">プロフィール画像を設定</h1>
      <p className="mt-3 text-sm leading-6 text-text-secondary">公開プロフィールとヘッダーに表示する写真を設定できます。写真がなくても、イニシャルで始められます。</p>
      <div className="mt-6 grid gap-3 rounded-xl border border-border-default bg-primary p-4">
        <AvatarPicker avatarUrl={avatarUrl} onChange={onChange} />
      </div>
    </section>
  )
}

function IdentityStep({ displayName, onDisplayNameChange, onUsernameChange, username }: { displayName: string; onDisplayNameChange: (value: string) => void; onUsernameChange: (value: string) => void; username: string }) {
  const usernameValid = USERNAME_PATTERN.test(username.trim().toLowerCase())

  return (
    <section>
      <p className="text-xs font-semibold uppercase tracking-wider text-text-muted">IDENTITY</p>
      <h1 className="mt-3 text-2xl font-semibold tracking-tight text-text-primary" id="onboarding-title">あなたの名前を設定</h1>
      <p className="mt-3 text-sm leading-6 text-text-secondary">表示名はプロフィールに、ユーザー名はPeopleの検索と公開URLに使われます。</p>
      <div className="mt-6 grid gap-5">
        <label className="grid gap-2">
          <span className="text-sm font-semibold text-text-primary">表示名</span>
          <input autoComplete="name" autoFocus className="h-11 rounded-lg border border-border-default bg-primary px-3 text-sm text-text-primary outline-none placeholder:text-text-muted focus:border-brand/60 focus:ring-2 focus:ring-brand/20" maxLength={80} onChange={(event) => onDisplayNameChange(event.target.value)} placeholder="例: Taro" value={displayName} />
        </label>
        <label className="grid gap-2">
          <span className="text-sm font-semibold text-text-primary">ユーザー名</span>
          <input autoComplete="username" className="h-11 rounded-lg border border-border-default bg-primary px-3 text-sm text-text-primary outline-none placeholder:text-text-muted focus:border-brand/60 focus:ring-2 focus:ring-brand/20" maxLength={32} minLength={3} onChange={(event) => onUsernameChange(event.target.value.toLowerCase())} pattern="[a-z0-9_]{3,32}" placeholder="taro_renote" value={username} />
          <span className={username && !usernameValid ? "text-xs text-status-failed" : "text-xs text-text-muted"}>3〜32文字の半角英数字と_を使えます。</span>
        </label>
      </div>
    </section>
  )
}

function NotificationsStep({ enabled, onChange }: { enabled: boolean; onChange: (value: boolean) => void }) {
  return (
    <section>
      <p className="text-xs font-semibold uppercase tracking-wider text-text-muted">NOTIFICATIONS</p>
      <h1 className="mt-3 text-2xl font-semibold tracking-tight text-text-primary" id="onboarding-title">お知らせを受け取りますか？</h1>
      <p className="mt-3 text-sm leading-6 text-text-secondary">承認待ちや共有された予定などのアプリ内お知らせを、通知とベルで確認できます。</p>
      <button aria-pressed={enabled} className={`mt-6 flex w-full items-center justify-between gap-4 rounded-xl border p-4 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 ${enabled ? "border-brand/50 bg-brand-muted" : "border-border-default bg-primary hover:bg-hover"}`} onClick={() => onChange(!enabled)} type="button">
        <span className="flex items-center gap-3"><Bell aria-hidden className="h-5 w-5 text-text-secondary" /><span><span className="block text-sm font-semibold text-text-primary">アプリ内通知</span><span className="mt-1 block text-xs text-text-muted">{enabled ? "受け取る" : "受け取らない"}</span></span></span>
        <span className={`relative h-6 w-11 rounded-full transition-colors ${enabled ? "bg-brand" : "bg-border-default"}`}><span className={`absolute top-1 h-4 w-4 rounded-full bg-card transition-transform ${enabled ? "translate-x-6" : "translate-x-1"}`} /></span>
      </button>
    </section>
  )
}

function SocialLinksStep({ links, onChange }: { links: SocialLinks; onChange: (value: SocialLinks) => void }) {
  const update = (key: keyof SocialLinks, value: string) => onChange({ ...links, [key]: value })

  return (
    <section>
      <p className="text-xs font-semibold uppercase tracking-wider text-text-muted">LINKS</p>
      <h1 className="mt-3 text-2xl font-semibold tracking-tight text-text-primary" id="onboarding-title">SNSリンクを追加</h1>
      <p className="mt-3 text-sm leading-6 text-text-secondary">公開プロフィールに表示するリンクです。あとからプロフィール編集画面で変更できます。</p>
      <div className="mt-6 grid gap-4">
        <LinkField label="X" onChange={(value) => update("x", value)} placeholder="https://x.com/username" value={links.x} />
        <LinkField label="GitHub" onChange={(value) => update("github", value)} placeholder="https://github.com/username" value={links.github} />
        <LinkField label="Webサイト" onChange={(value) => update("website", value)} placeholder="https://example.com" value={links.website} />
      </div>
    </section>
  )
}

function LinkField({ label, onChange, placeholder, value }: { label: string; onChange: (value: string) => void; placeholder: string; value: string }) {
  return <label className="grid gap-2"><span className="text-sm font-semibold text-text-primary">{label}（任意）</span><input autoComplete="url" className="h-11 rounded-lg border border-border-default bg-primary px-3 text-sm text-text-primary outline-none placeholder:text-text-muted focus:border-brand/60 focus:ring-2 focus:ring-brand/20" onChange={(event) => onChange(event.target.value)} placeholder={placeholder} type="url" value={value} /></label>
}

function WelcomeStep({ displayName, username }: { displayName: string; username: string }) {
  return (
    <section className="text-center">
      <span className="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-brand text-brand-foreground"><UserRound aria-hidden className="h-6 w-6" /></span>
      <p className="mt-6 text-xs font-semibold uppercase tracking-wider text-text-muted">WELCOME</p>
      <h1 className="mt-3 text-2xl font-semibold tracking-tight text-text-primary" id="onboarding-title">ようこそ、{displayName || "ReNote User"}さん</h1>
      <p className="mt-3 text-sm leading-6 text-text-secondary">@{username || "user"} として、メモ・予定・Focusをあなたのペースで始められます。</p>
    </section>
  )
}
