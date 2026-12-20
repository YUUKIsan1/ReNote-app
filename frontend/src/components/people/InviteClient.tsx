"use client"

import Link from "next/link"
import { useEffect, useState } from "react"
import { Loader2, Users } from "lucide-react"
import { createLoginPath } from "@/lib/auth/redirects"
import { fetchInvitePreview, type InvitePreview } from "@/lib/api/invites"
import { FollowButton } from "@/components/people/FollowButton"
import { createSupabaseBrowserClient } from "@/lib/supabase/client"

type Phase = "loading" | "ready" | "error"

export function InviteClient({ publicId }: { publicId: string }) {
  const [phase, setPhase] = useState<Phase>("loading")
  const [invite, setInvite] = useState<InvitePreview | null>(null)
  const [signedIn, setSignedIn] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let active = true

    async function boot() {
      try {
        const preview = await fetchInvitePreview(publicId)
        if (!active) return
        setInvite(preview)

        const supabase = createSupabaseBrowserClient()
        const {
          data: { session },
        } = await supabase.auth.getSession()
        if (!active) return
        setSignedIn(Boolean(session))
        setPhase("ready")
      } catch (bootError: unknown) {
        console.error("[invite] failed", bootError)
        if (!active) return
        setError(bootError instanceof Error ? bootError.message : "プロフィールを開けませんでした")
        setPhase("error")
      }
    }

    void boot()
    return () => {
      active = false
    }
  }, [publicId])

  const profileHref = invite ? `/u/${invite.username}` : "/people"
  const loginHref = createLoginPath(profileHref)

  return (
    <main className="mx-auto flex min-h-[70vh] w-full max-w-lg flex-col justify-center px-5 py-12 sm:px-8">
      <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-brand">
        プロフィールの共有
      </p>
      <h1 className="mt-3 text-2xl font-semibold text-text-primary">プロフィールを見る</h1>
      <p className="mt-2 text-sm leading-6 text-text-secondary">
        公開プロフィールからフォローできます。つながり申請は不要です。
      </p>

      <section className="mt-8 rounded-2xl border border-border-default bg-card p-6">
        {phase === "loading" && (
          <div className="flex items-center gap-3 text-sm text-text-secondary">
            <Loader2 className="h-4 w-4 animate-spin" />
            プロフィールを確認しています…
          </div>
        )}

        {invite && phase === "ready" && (
          <>
            <div className="flex items-start gap-4">
              <span className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-brand text-sm font-semibold text-brand-foreground">
                {invite.initials}
              </span>
              <div className="min-w-0">
                <p className="text-base font-semibold text-text-primary">{invite.display_name}</p>
                <p className="mt-0.5 text-sm text-text-secondary">@{invite.username}</p>
                <p className="mt-1 font-mono text-[11px] text-text-muted">{invite.public_id}</p>
              </div>
            </div>

            <div className="mt-6 space-y-3">
              {signedIn ? (
                <FollowButton
                  initials={invite.initials}
                  publicId={invite.public_id}
                  username={invite.username}
                />
              ) : (
                <Link
                  className="inline-flex h-10 w-full items-center justify-center rounded-lg bg-brand text-sm font-medium text-brand-foreground transition-colors hover:bg-brand-hover"
                  href={loginHref}
                >
                  ログインしてフォローする
                </Link>
              )}
              <Link
                className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg border border-border-default text-sm font-medium text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
                href={profileHref}
              >
                <Users className="h-4 w-4" />
                プロフィールを開く
              </Link>
            </div>
          </>
        )}

        {phase === "error" && (
          <div className="space-y-4">
            <p className="rounded-lg border border-status-failed/30 bg-status-failed/10 px-4 py-3 text-sm text-status-failed">
              {error ?? "プロフィールを開けませんでした"}
            </p>
            <Link
              className="inline-flex h-10 w-full items-center justify-center rounded-lg border border-border-default text-sm font-medium text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
              href="/people"
            >
              People へ戻る
            </Link>
          </div>
        )}
      </section>
    </main>
  )
}
