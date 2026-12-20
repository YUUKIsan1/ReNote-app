"use client"

import Link from "next/link"
import { useRouter } from "next/navigation"
import { useEffect, useState } from "react"
import { ArrowLeft } from "lucide-react"
import { AvatarPicker } from "@/components/profile/AvatarPicker"
import { fetchMeProfile, updateMe } from "@/lib/api/me"
import type { MeUser } from "@/types/me"
import { PageLoading } from "@/components/common/PageLoading"
import { notifyProfileUpdated } from "@/lib/profile/events"

export default function MeEditPage() {
  const router = useRouter()
  const [user, setUser] = useState<MeUser | null>(null)
  const [displayName, setDisplayName] = useState("")
  const [username, setUsername] = useState("")
  const [avatarUrl, setAvatarUrl] = useState("")
  const [notificationsEnabled, setNotificationsEnabled] = useState(true)
  const [socialLinks, setSocialLinks] = useState({ x: "", github: "", website: "" })
  const [pilotStatement, setPilotStatement] = useState("")
  const [bio, setBio] = useState("")
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let active = true

    fetchMeProfile()
      .then((nextUser) => {
        if (!active) return
        setUser(nextUser)
        setDisplayName(nextUser.display_name)
        setUsername(nextUser.username ?? "")
        setAvatarUrl(nextUser.avatar_url ?? "")
        setNotificationsEnabled(nextUser.notifications_enabled)
        setSocialLinks(nextUser.social_links ?? { x: "", github: "", website: "" })
        setPilotStatement(nextUser.pilot_statement)
        setBio(nextUser.bio)
        setError(null)
      })
      .catch((fetchError: unknown) => {
        if (!active) return
        console.error("[me] failed to load edit profile", fetchError)
        setUser(null)
        setError(fetchError instanceof Error ? fetchError.message : "読み込みに失敗しました")
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => {
      active = false
    }
  }, [])

  async function handleSave() {
    if (!displayName.trim() || !username.trim() || pilotStatement.length > 80 || bio.length > 240 || saving) return

    setSaving(true)
    setError(null)

    try {
      await updateMe({
        display_name: displayName.trim(),
        username: username.trim(),
        pilot_statement: pilotStatement.trim(),
        bio: bio.trim(),
        avatar_url: avatarUrl.trim(),
        notifications_enabled: notificationsEnabled,
        social_links: socialLinks,
      })
      notifyProfileUpdated()
      router.push("/me")
    } catch (saveError) {
      console.error("[me] failed to update profile", saveError)
      setError("プロフィールの保存に失敗しました。入力内容を確認してください。")
      setSaving(false)
    }
  }

  if (loading) {
    return <PageLoading label="プロフィールを読み込み中…" />
  }

  if (!user) {
    return (
      <main className="mx-auto w-full max-w-2xl px-5 py-8">
        <p className="text-sm text-status-failed">{error ?? "プロフィールを読み込めませんでした"}</p>
      </main>
    )
  }

  return (
    <div className="mx-auto w-full max-w-[760px] px-8 py-8">
      <Link href="/me" className="inline-flex items-center gap-2 text-sm font-medium text-text-secondary transition-colors hover:text-text-primary">
        <ArrowLeft className="h-4 w-4" />
        マイページへ戻る
      </Link>

      <section className="mt-7 rounded-xl border border-border-default bg-card p-6">
        <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-text-muted">
          プロフィールを編集
        </p>
        <h1 className="mt-2 text-2xl font-semibold text-text-primary">Pilot profile</h1>

        <div className="mt-6 grid gap-5">
          <label className="block">
            <span className="text-xs font-semibold text-text-secondary">表示名</span>
            <input
              className="mt-2 h-10 w-full rounded-lg border border-border-default bg-primary px-3 text-sm text-text-primary outline-none placeholder:text-text-muted focus:border-brand/60 focus:ring-2 focus:ring-brand/20"
              maxLength={80}
              onChange={(event) => setDisplayName(event.target.value)}
              placeholder="表示名"
              value={displayName}
            />
          </label>
          <label className="block">
            <span className="text-xs font-semibold text-text-secondary">ユーザー名</span>
            <input
              className="mt-2 h-10 w-full rounded-lg border border-border-default bg-primary px-3 text-sm text-text-primary outline-none placeholder:text-text-muted focus:border-brand/60 focus:ring-2 focus:ring-brand/20"
              onChange={(event) => setUsername(event.target.value)}
              placeholder="renote_user"
              value={username}
            />
            <span className="mt-1 block text-xs text-text-muted">
              Peopleの検索と、他人から見たプロフィールに使われます。
            </span>
          </label>
          <section>
            <span className="text-xs font-semibold text-text-secondary">プロフィール写真</span>
            <div className="mt-2">
              <AvatarPicker
                avatarUrl={avatarUrl}
                disabled={saving}
                initials={user.initials}
                onChange={setAvatarUrl}
              />
            </div>
          </section>
          <label className="block">
            <span className="text-xs font-semibold text-text-secondary">公開ID</span>
            <input
              className="mt-2 h-10 w-full rounded-lg border border-border-default bg-primary px-3 text-sm text-text-muted outline-none"
              disabled
              value={user.public_id ?? "ID未設定"}
            />
          </label>
          <fieldset className="grid gap-3">
            <legend className="text-xs font-semibold text-text-secondary">公開リンク</legend>
            {[
              ["x", "X", "https://x.com/username"],
              ["github", "GitHub", "https://github.com/username"],
              ["website", "Webサイト", "https://example.com"],
            ].map(([key, label, placeholder]) => (
              <label className="grid gap-1" key={key}>
                <span className="text-xs text-text-muted">{label}</span>
                <input
                  autoComplete="url"
                  className="h-10 w-full rounded-lg border border-border-default bg-primary px-3 text-sm text-text-primary outline-none placeholder:text-text-muted focus:border-brand/60 focus:ring-2 focus:ring-brand/20"
                  onChange={(event) => setSocialLinks((current) => ({ ...current, [key]: event.target.value }))}
                  placeholder={placeholder}
                  type="url"
                  value={socialLinks[key as keyof typeof socialLinks]}
                />
              </label>
            ))}
          </fieldset>
          <label className="flex items-center justify-between gap-4 rounded-lg border border-border-default bg-primary p-3">
            <span>
              <span className="block text-sm font-semibold text-text-primary">アプリ内通知</span>
              <span className="mt-1 block text-xs text-text-muted">通知とベルにお知らせを表示します。</span>
            </span>
            <input
              checked={notificationsEnabled}
              className="h-4 w-4 accent-brand"
              onChange={(event) => setNotificationsEnabled(event.target.checked)}
              type="checkbox"
            />
          </label>
          <label className="block">
            <span className="flex items-center justify-between text-xs font-semibold text-text-secondary">
              紹介文
              <span className={bio.length > 240 ? "text-status-failed" : "text-text-muted"}>
                {bio.length}/240
              </span>
            </span>
            <textarea
              className="mt-2 min-h-28 w-full resize-none rounded-lg border border-border-default bg-primary px-3 py-2 text-sm leading-6 text-text-primary outline-none focus:border-brand/60 focus:ring-2 focus:ring-brand/20"
              maxLength={240}
              onChange={(event) => setBio(event.target.value)}
              placeholder="何を作り、何を公開しているか。"
              value={bio}
            />
            <span className="mt-1 block text-xs text-text-muted">他人のプロフィールに出ます。</span>
          </label>
          <label className="block">
            <span className="flex items-center justify-between text-xs font-semibold text-text-secondary">
              Pilot statement
              <span className={pilotStatement.length > 80 ? "text-status-failed" : "text-text-muted"}>
                {pilotStatement.length}/80
              </span>
            </span>
            <textarea
              className="mt-2 min-h-24 w-full resize-none rounded-lg border border-border-default bg-primary px-3 py-2 text-sm leading-6 text-text-primary outline-none focus:border-brand/60 focus:ring-2 focus:ring-brand/20"
              maxLength={100}
              onChange={(event) => setPilotStatement(event.target.value)}
              placeholder="深夜に判断する人。AI は方位を提案する側。"
              value={pilotStatement}
            />
          </label>
        </div>

        {error && (
          <p className="mt-4 rounded-lg border border-status-failed/30 bg-status-failed/10 px-3 py-2 text-xs text-status-failed">
            {error}
          </p>
        )}

        <div className="mt-6 flex justify-end gap-2">
          <Link
            href="/me"
            className="inline-flex h-10 items-center rounded-lg border border-border-default px-4 text-sm font-medium text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
          >
            キャンセル
          </Link>
          <button
            className="inline-flex h-10 items-center rounded-lg bg-brand px-4 text-sm font-medium text-brand-foreground transition-colors hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-40"
            disabled={!displayName.trim() || !username.trim() || pilotStatement.length > 80 || bio.length > 240 || saving}
            onClick={handleSave}
            type="button"
          >
            {saving ? "保存中..." : "保存"}
          </button>
        </div>
      </section>
    </div>
  )
}
