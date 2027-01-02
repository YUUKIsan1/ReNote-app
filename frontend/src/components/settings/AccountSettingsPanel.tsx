"use client"

import Link from "next/link"
import { useEffect, useRef, useState } from "react"
import { ArrowRight, LogOut, UserRound } from "lucide-react"
import { fetchMeProfile } from "@/lib/api/me"
import { useGuestGate } from "@/lib/auth/guest-gate"
import { DetachedTemplates } from "@/components/settings/DetachedTemplates"
import { QuickMemoShortcutSettings } from "@/components/settings/QuickMemoShortcutSettings"
import { AccountWithdrawalSection } from "@/components/settings/AccountWithdrawalSection"
import { UpdatePasswordForm } from "@/components/auth/UpdatePasswordForm"
import type { MeUser } from "@/types/me"

export function AccountSettingsPanel() {
  const { sessionUserId } = useGuestGate()
  const [account, setAccount] = useState<MeUser | null>(null)
  const [loading, setLoading] = useState(true)
  const initialSectionIdRef = useRef<string | null>(null)

  useEffect(() => {
    let active = true

    fetchMeProfile()
      .then((user) => {
        if (!active) return
        setAccount(user)
      })
      .catch((fetchError: unknown) => {
        console.error("[settings] failed to fetch account", fetchError)
        if (active) setAccount(null)
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    if (loading) {
      initialSectionIdRef.current = window.location.hash.replace(/^#/, "") || null
      return
    }

    const sectionId = initialSectionIdRef.current ?? window.location.hash.replace(/^#/, "")
    initialSectionIdRef.current = null
    if (!sectionId) return

    const frame = window.requestAnimationFrame(() => {
      document.getElementById(sectionId)?.scrollIntoView({ block: "start" })
    })

    return () => window.cancelAnimationFrame(frame)
  }, [loading])

  return (
    <div className="space-y-4">
      <QuickMemoShortcutSettings />
      {loading ? (
        <div className="scroll-mt-28 h-40 animate-pulse rounded-md border border-border-default bg-card" id="settings-account" />
      ) : account ? <section className="scroll-mt-28 rounded-md border border-border-default bg-card p-4" id="settings-account">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <UserRound aria-hidden className="h-4 w-4 text-brand" />
            <h2 className="text-sm font-semibold text-text-primary">アカウント情報</h2>
          </div>
          <Link
            className="action-secondary"
            href="/me/edit"
          >
            プロフィールを編集
            <ArrowRight aria-hidden className="h-3.5 w-3.5" />
          </Link>
        </div>

        <div className="mt-4 grid gap-3 md:grid-cols-2">
          <AccountInfoCell label="表示名" value={account.display_name} />
          <AccountInfoCell label="メール" value={account.email} />
          <AccountInfoCell label="ユーザー名" value={`@${account.username ?? "user"}`} />
          <AccountInfoCell label="公開ID" value={account.public_id ?? "ID未設定"} />
        </div>

        <p className="mt-4 flex items-start gap-2 rounded-md border border-border-default bg-primary px-3 py-3 text-xs leading-5 text-text-muted">
          <LogOut aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          ログアウトは画面左下のサイドバーから行えます。活動サマリやチャンネル内訳はプロファイル画面で確認できます。
        </p>
      </section> : (
        <div className="scroll-mt-28 rounded-md border border-status-failed/30 bg-status-failed/10 p-4 text-sm text-status-failed" id="settings-account">
          アカウント情報を取得できませんでした
        </div>
      )}
      {account && (
        <section className="scroll-mt-28 rounded-xl border border-border-default bg-card p-5" id="settings-password">
          <h2 className="text-base font-semibold text-text-primary">パスワードを変更する</h2>
          <p className="mt-2 text-sm leading-6 text-text-secondary">
            新しいパスワードを設定します。忘れた場合は、ログアウトしてログイン画面から再設定メールを送ってください。
          </p>
          <div className="mt-4">
            <UpdatePasswordForm submitLabel="パスワードを更新する" />
          </div>
        </section>
      )}
      {sessionUserId && <DetachedTemplates key={sessionUserId} owner={sessionUserId} />}
      {account && <AccountWithdrawalSection />}
    </div>
  )
}

function AccountInfoCell({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border border-border-default bg-primary px-3 py-3">
      <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-text-muted">{label}</p>
      <p className="mt-2 truncate text-sm font-semibold text-text-primary">{value}</p>
    </div>
  )
}
