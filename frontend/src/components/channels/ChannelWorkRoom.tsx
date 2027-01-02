"use client"

import Link from "next/link"
import { useRouter } from "next/navigation"
import { useEffect, useState } from "react"
import { Timer } from "lucide-react"
import { DailyFocusGoal } from "./DailyFocusGoal"
import { ActionLabel } from "@/components/common/ActionFeedback"
import { FocusLine } from "@/components/focus/FocusLines"
import { startFocusSession } from "@/lib/api/focus"
import { focusEstimate } from "@/lib/channels/focus-log"
import { plannedSeconds, readFocusSetup, saveFocusSetup } from "@/lib/channels/focus-setup"
import type { Channel } from "@/types/channel"
import type { FocusSession, FocusState } from "@/types/focus"

export function useRoomRefresh(refresh: () => void, initial: boolean) {
  useEffect(() => {
    if (initial) refresh()
    const visibleRefresh = () => {
      if (document.visibilityState === "visible") refresh()
    }
    const timer = window.setInterval(visibleRefresh, 15_000)
    document.addEventListener("visibilitychange", visibleRefresh)
    return () => {
      document.removeEventListener("visibilitychange", visibleRefresh)
      window.clearInterval(timer)
    }
  }, [refresh, initial])
}

export function FocusMembers({ members }: { members: FocusSession[] }) {
  if (!members.length) return null
  return (
    <section className="mt-4 border-t border-border-default pt-3">
      <h2 className="flex items-center gap-2 text-xs font-semibold text-text-secondary">
        <span className="size-2 rounded-full bg-brand" />{members.length}人が集中中
      </h2>
      <ul className="mt-3 space-y-3">
        {members.map(member => (
          <li key={member.id} className="flex items-start gap-2.5">
            <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-full bg-hover text-xs font-semibold text-text-secondary">
              {member.user?.initials ?? "U"}
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline justify-between gap-2">
                <span className="truncate text-sm font-medium text-text-primary">{member.user?.display_name || member.user?.username || "参加者"}</span>
                <span className="shrink-0 text-xs tabular-nums text-text-muted">{focusEstimate(member)}</span>
              </div>
              {member.intention && <p className="mt-0.5 text-sm text-text-secondary [overflow-wrap:anywhere]">{member.intention}</p>}
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}

export function ChannelWorkRoom({ channel, state }: { channel: Channel; state: FocusState | null }) {
  const router = useRouter()
  const [setup, setSetup] = useState(() => readFocusSetup(channel.slug))
  const minutes = setup.focusMinutes
  const [initialMinutes] = useState(minutes)
  const [intention, setIntention] = useState("")
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState("")
  const session = state?.active_session
  const active = session?.channel?.slug === channel.slug ? session : null
  const href = `/channels/${channel.slug}/focus`
  const choices = Array.from(new Set([15, 25, 50, initialMinutes])).sort((a, b) => a - b)

  function updateSetup(focusMinutes: number, dailyGoalMinutes: number) {
    const next = { ...setup, focusMinutes, dailyGoalMinutes }
    setSetup(next)
    saveFocusSetup(channel.slug, next)
  }

  async function start() {
    if (starting) return
    setStarting(true)
    setError("")
    try {
      await startFocusSession({ channel_id: channel.id, planned_seconds: plannedSeconds(minutes), intention: intention.trim() })
      router.push(href)
    } catch {
      setStarting(false)
      setError("集中を開始できませんでした。進行中のタイマーがないか確認してください。")
    }
  }

  return (
    <section className="rounded-xl border border-border-default bg-card p-4 sm:p-5">
      <div className="mb-3 flex min-h-11 flex-wrap items-center justify-between gap-x-2">
        <h2 className="flex items-center gap-2 text-base font-semibold text-text-primary">
          <Timer aria-hidden className="size-5 shrink-0 text-brand" />もくもく作業部屋
        </h2>
        {!session && <Link href={href} className="inline-flex min-h-11 shrink-0 items-center text-xs text-text-secondary">詳細設定</Link>}
      </div>
      {active ? (
        <div className="space-y-3">
          <p className="text-sm font-medium text-text-primary [overflow-wrap:anywhere]">{active.intention || "集中中"}</p>
          <Link href={href} className="action-primary min-h-11 w-full">Focusへ戻る · {focusEstimate(active)}</Link>
        </div>
      ) : (
        <>
          <FocusLine value={intention} onChange={setIntention} />
          <p className="mt-4 text-sm font-semibold text-text-primary">今回の集中時間</p>
          <div className="mb-3 mt-2 flex gap-2" role="group" aria-label="集中時間">
            {choices.map(value => (
              <button key={value} type="button" aria-pressed={minutes === value}
                className="min-h-11 flex-1 rounded-lg border border-border-default text-sm font-medium text-text-secondary hover:bg-hover aria-pressed:border-brand aria-pressed:bg-brand/10 aria-pressed:text-brand"
                onClick={() => updateSetup(value, setup.dailyGoalMinutes)}>{value}分</button>
            ))}
          </div>
          {!session && (
            <div className="mb-4 border-t border-border-default pt-3">
              <DailyFocusGoal minutes={setup.dailyGoalMinutes} onChange={goal => updateSetup(minutes, goal)} />
              <p className="mt-1 text-xs text-text-muted">今日の合計時間です。休憩は含みません。</p>
            </div>
          )}
          {session ? (
            <Link className="action-secondary min-h-11 w-full" href={session.channel ? `/channels/${session.channel.slug}/focus` : "/dashboard"}>
              進行中の集中に戻る
            </Link>
          ) : (
            <button className="action-primary min-h-11 w-full" disabled={starting || [...intention.trim()].length > 60} type="button" onClick={() => void start()}>
              <ActionLabel busy={starting} pendingText="開始中…">宣言して始める</ActionLabel>
            </button>
          )}
          {error && <p className="mt-2 text-sm text-status-failed" role="alert">{error}</p>}
        </>
      )}
      <FocusMembers members={state?.active_members ?? []} />
    </section>
  )
}
