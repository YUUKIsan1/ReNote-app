"use client"

import { LoadingRows } from "@/components/common/LoadingRows"
import { ActionLabel } from "@/components/common/ActionFeedback"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { useEffect, useState } from "react"
import { createLoginPath } from "@/lib/auth/redirects"
import { createSupabaseBrowserClient } from "@/lib/supabase/client"
import { joinCalendarInvite, previewCalendarInvite, type CalendarInvitePreview } from "@/lib/api/calendar"

export function CalendarInviteClient({ token }: { token: string }) {
  const router = useRouter()
  const [invite, setInvite] = useState<CalendarInvitePreview | null>(null)
  const [guest, setGuest] = useState(false)
  const [joining, setJoining] = useState(false)
  const [error, setError] = useState("")

  useEffect(() => {
    let active = true
    async function load() {
      try {
        const { data } = await createSupabaseBrowserClient().auth.getSession()
        if (!active) return
        if (!data.session) {
          setGuest(true)
          return
        }
        const preview = await previewCalendarInvite(token)
        if (active) setInvite(preview)
      } catch {
        if (active) setError("招待を確認できませんでした。リンクが有効か、オーナーに確認してください。")
      }
    }
    void load()
    return () => { active = false }
  }, [token])

  async function join() {
    setJoining(true)
    setError("")
    try {
      await joinCalendarInvite(token)
      router.replace("/calendar")
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "参加できませんでした。")
      setJoining(false)
    }
  }

  return (
    <main className="mx-auto flex min-h-[70vh] max-w-lg flex-col justify-center px-5 py-12">
      <h1 className="text-2xl font-semibold text-text-primary">予定ラベルへの招待</h1>
      <section className="mt-5 rounded-xl border border-border-default bg-card p-5 text-sm leading-6 text-text-secondary">
        {guest ? (
          <Link className="action-primary mt-5 w-full" href={createLoginPath(`/calendar-list-invites/${encodeURIComponent(token)}`)}>
            ログインして招待を確認
          </Link>
        ) : invite ? (
          <>
            <h2 className="break-words text-lg font-semibold text-text-primary">{invite.name}</h2>
            <p className="mb-4 break-all">@{invite.owner_name} の予定ラベル</p>
            {invite.already_member ? (
              <Link className="action-primary mt-5 w-full" href="/calendar">カレンダーを開く</Link>
            ) : invite.full ? (
              <p>無料で共有できるのは2人までです</p>
            ) : (
              <>
                <p>参加すると、このラベルに入れた予定は非公開でもお互いにタイトルと説明が見えます。編集できるのは自分が作った予定だけです。</p>
                <button aria-busy={joining} className="action-primary mt-5 w-full" disabled={joining} onClick={join} type="button">
                  <ActionLabel busy={joining} pendingText="参加中…">参加する</ActionLabel>
                </button>
              </>
            )}
          </>
        ) : !error && <LoadingRows label="招待を確認しています…" rows={1} />}
        {error && (
          <>
            <p className="mt-3 text-status-failed" role="alert">{error}</p>
            <Link
              className="mt-2 inline-flex min-h-11 items-center rounded-md font-semibold text-brand hover:underline focus-visible:ring-2 focus-visible:ring-brand"
              href="/calendar"
            >
              カレンダーに戻る
            </Link>
          </>
        )}
      </section>
    </main>
  )
}
