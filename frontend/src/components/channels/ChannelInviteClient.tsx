"use client"

import Link from "next/link"
import { useEffect, useState } from "react"
import { useRouter } from "next/navigation"
import { Loader2, Users } from "lucide-react"
import { createLoginPath } from "@/lib/auth/redirects"
import {
  fetchChannelInvitePreview,
  joinChannelInvite,
  type ChannelInvitePreview,
} from "@/lib/api/channels"
import { channelInvitePath } from "@/lib/channels/invite"
import { createSupabaseBrowserClient } from "@/lib/supabase/client"

export function ChannelInviteClient({ token }: { token: string }) {
  const router = useRouter()
  const [invite, setInvite] = useState<ChannelInvitePreview | null>(null)
  const [signedIn, setSignedIn] = useState(false)
  const [joining, setJoining] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let active = true

    async function boot() {
      try {
        const [preview, sessionResult] = await Promise.all([
          fetchChannelInvitePreview(token),
          createSupabaseBrowserClient().auth.getSession(),
        ])
        if (!active) return
        setInvite(preview)
        setSignedIn(Boolean(sessionResult.data.session))
      } catch (bootError) {
        if (!active) return
        setError(bootError instanceof Error ? bootError.message : "招待リンクを開けませんでした")
      }
    }

    void boot()
    return () => {
      active = false
    }
  }, [token])

  async function join() {
    setJoining(true)
    setError(null)
    try {
      const result = await joinChannelInvite(token)
      router.replace(`/channels/${result.channel.slug}`)
    } catch (joinError) {
      setError(joinError instanceof Error ? joinError.message : "Channelに参加できませんでした")
      setJoining(false)
    }
  }

  const loginHref = createLoginPath(channelInvitePath(token))

  return (
    <main className="mx-auto flex min-h-[70vh] w-full max-w-lg flex-col justify-center px-5 py-12 sm:px-8">
      <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-brand">
        CHANNEL INVITE
      </p>
      <h1 className="mt-3 text-2xl font-semibold text-text-primary">Channelに招待されています</h1>
      <p className="mt-2 text-sm leading-6 text-text-secondary">
        参加すると、同じ宣言を見て集中を始められます。公開の探索からは入れません。
      </p>

      <section className="mt-8 rounded-2xl border border-border-default bg-card p-6">
        {!invite && !error && (
          <div className="flex items-center gap-3 text-sm text-text-secondary">
            <Loader2 className="h-4 w-4 animate-spin" />
            招待情報を確認しています…
          </div>
        )}

        {invite && (
          <>
            <div className="flex items-start gap-4">
              <span className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-brand text-brand-foreground">
                <Users className="h-5 w-5" />
              </span>
              <div className="min-w-0">
                <p className="text-base font-semibold text-text-primary">{invite.channel.name}</p>
                <p className="mt-1 text-sm text-text-secondary">オーナー: {invite.channel.owner_name}</p>
                {invite.channel.description ? (
                  <p className="mt-2 text-sm leading-6 text-text-secondary">{invite.channel.description}</p>
                ) : null}
              </div>
            </div>

            <div className="mt-6">
              {signedIn ? (
                <button
                  className="inline-flex h-10 w-full items-center justify-center rounded-lg bg-brand text-sm font-medium text-brand-foreground transition-colors hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-60"
                  disabled={joining}
                  onClick={() => void join()}
                  type="button"
                >
                  {joining ? "参加しています…" : "このChannelに参加"}
                </button>
              ) : (
                <Link
                  className="inline-flex h-10 w-full items-center justify-center rounded-lg bg-brand text-sm font-medium text-brand-foreground transition-colors hover:bg-brand-hover"
                  href={loginHref}
                >
                  ログインして参加
                </Link>
              )}
            </div>
          </>
        )}

        {error && (
          <div className="mt-4 space-y-4">
            <p className="rounded-lg border border-status-failed/30 bg-status-failed/10 px-4 py-3 text-sm text-status-failed">
              {error}
            </p>
            <Link
              className="inline-flex h-10 w-full items-center justify-center rounded-lg border border-border-default text-sm font-medium text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
              href="/channels"
            >
              Channelへ
            </Link>
          </div>
        )}
      </section>
    </main>
  )
}
