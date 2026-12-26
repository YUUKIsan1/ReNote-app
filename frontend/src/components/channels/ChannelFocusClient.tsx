"use client"

import Link from "next/link"
import { useParams, useRouter } from "next/navigation"
import { useCallback, useEffect, useState, type ReactNode } from "react"
import {
  ChevronLeft,
  Clock3,
  Minus,
  Pause,
  Play,
  Square,
  Timer,
} from "lucide-react"
import { useConfirmDialog } from "@/components/common/ConfirmDialogProvider"
import { useFocusNavigation } from "@/lib/channels/focus-navigation"
import { DailyFocusGoal } from "./DailyFocusGoal"
import { FocusCompletion, FocusLine } from "@/components/focus/FocusLines"
import { FocusMembers, useRoomRefresh } from "./ChannelWorkRoom"
import { ApiException } from "@/lib/api/client"
import { PageLoading } from "@/components/common/PageLoading"
import { fetchChannel } from "@/lib/api/channels"
import {
  completeFocusSession,
  fetchFocusState,
  pauseFocusSession,
  resumeFocusSession,
  startFocusSession,
} from "@/lib/api/focus"
import {
  BREAK_MINUTE_RANGE,
  BREAK_MINUTE_STEP,
  FOCUS_MINUTE_RANGE,
  FOCUS_MINUTE_STEP,
  dailyFocusProgress,
  readFocusSetup,
  saveFocusSetup,
  formatClock,
  formatCountdown,
  formatSignedTimer,
  normalizeFocusSetup,
  plannedSeconds,
  sessionEndAt,
  setCount,
  stepMinutes,
  type ChannelFocusSetup,
} from "@/lib/channels/focus-setup"
import type { Channel } from "@/types/channel"
import type { FocusSession, FocusState } from "@/types/focus"

export function ChannelFocusClient() {
  const params = useParams<{ slug: string }>()
  return <RoomTimer key={params.slug} slug={params.slug} />
}

function RoomTimer({ slug }: { slug: string }) {
  const router = useRouter()
  const [channel, setChannel] = useState<Channel | null>(null)
  const [focusState, setFocusState] = useState<FocusState | null>(null)
  const [setup, setSetup] = useState<ChannelFocusSetup>(() => normalizeFocusSetup())
  const [breakUntil, setBreakUntil] = useState<number | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const activeSession = focusState?.active_session ?? null
  const session = activeSession?.channel?.slug === slug ? activeSession : null
  useFocusNavigation(Boolean(session && channel && !breakUntil))
  const refreshMembers = useCallback(() => {
    void fetchFocusState(slug, { includeSummary: false }).then(next => {
      // Keep the local clock and any unsent completion note mounted during polling.
      setFocusState(current => {
        if (!current || current.active_session?.id !== session?.id) return current
        if (session?.id && !next.active_session) return { ...current, active_session: null, active_members: next.active_members }
        return { ...current, active_members: next.active_members }
      })
    }).catch((reason: unknown) => {
      if (reason instanceof ApiException && [401, 403, 404].includes(reason.status)) {
        setFocusState(null)
        setChannel(null)
        setError("チャンネルを表示できません")
      }
    })
  }, [slug, session?.id])
  useRoomRefresh(refreshMembers, false)

  const reload = useCallback(async () => {
    const state = await fetchFocusState(slug, { includeSummary: true })
    setFocusState(state)
    return state
  }, [slug])

  useEffect(() => {
    let active = true
    const stored = readFocusSetup(slug)

    Promise.all([fetchChannel(slug), fetchFocusState(slug, { includeSummary: true })])
      .then(([channelData, state]) => {
        if (!active) return
        setSetup(stored)
        setChannel(channelData)
        setFocusState(state)
      })
      .catch((loadError: unknown) => {
        console.error("[channels] failed to load focus screen", loadError)
        if (active) setError("集中画面を読み込めませんでした")
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => {
      active = false
    }
  }, [slug])

  useEffect(() => {
    const otherSlug = activeSession?.channel?.slug
    if (!otherSlug || otherSlug === slug) return
    router.replace(`/channels/${otherSlug}/focus`)
  }, [activeSession?.channel?.slug, router, slug])

  function persistSetup(next: ChannelFocusSetup) {
    const normalized = normalizeFocusSetup(next)
    setSetup(normalized)
    saveFocusSetup(slug, normalized)
  }

  async function handleStart(intention: string) {
    if (!channel || saving) return
    setSaving(true)
    setError(null)
    persistSetup(setup)
    try {
      const started = await startFocusSession({
        planned_seconds: plannedSeconds(setup.focusMinutes),
        channel_id: channel.id,
        intention,
      })
      setFocusState(current => ({ ...current, active_members: current?.active_members ?? [], active_session: started }))
      setBreakUntil(null)
    } catch (startError: unknown) {
      console.error("[channels] failed to start focus", startError)
      setError("集中を開始できませんでした。進行中のセッションがないか確認してください。")
      await reload().catch(() => undefined)
    } finally {
      setSaving(false)
    }
  }

  async function handlePauseToggle() {
    if (!session || saving) return
    setSaving(true)
    setError(null)
    try {
      const updated =
        session.status === "paused"
          ? await resumeFocusSession(session.id)
          : await pauseFocusSession(session.id)
      setFocusState((current) => current && { ...current, active_session: updated })
    } catch (pauseError: unknown) {
      console.error("[channels] failed to toggle pause", pauseError)
      setError("タイマーを更新できませんでした")
    } finally {
      setSaving(false)
    }
  }

  async function handleFinish(startBreak: boolean, note?: string) {
    if (!session || saving) return
    setSaving(true)
    setError(null)
    try {
      await completeFocusSession(session.id, note)
      setFocusState(current => current && { ...current, active_session: null })
      if (startBreak) {
        setBreakUntil(Date.now() + setup.breakMinutes * 60 * 1000)
        void reload().catch(() => setError("今日の集中時間を更新できませんでした"))
      } else {
        router.replace(`/channels/${slug}`)
      }
    } catch (finishError) {
      if (finishError instanceof ApiException && [401, 403, 404].includes(finishError.status)) {
        setChannel(null)
        setError("集中状態を確認できません。チャンネルを開き直してください。")
        return
      }
      setError("集中時間を保存できませんでした。接続を確認して再度お試しください。")
    } finally {
      setSaving(false)
    }
  }

  if (loading || (activeSession?.channel && activeSession.channel.slug !== slug)) {
    return <PageLoading label="集中を読み込み中…" />
  }

  if (!channel) {
    return (
      <main className="mx-auto w-full max-w-[720px] px-5 py-6">
        <Link className="text-sm text-text-secondary" href="/channels">
          ← Channel
        </Link>
        <p className="mt-8 text-sm text-text-muted">{error ?? "チャンネルが見つかりません"}</p>
      </main>
    )
  }

  if (breakUntil) {
    return (
      <BreakScreen
        breakUntil={breakUntil}
        channel={channel}
        error={error}
        onSkip={() => {
          setBreakUntil(null)
        }}
      />
    )
  }

  if (session) {
    return (
      <FocusSessionScreen
        key={`${session.id}:${session.status}:${session.elapsed_seconds}`}
        channel={channel}
        error={error}
        focusState={focusState}
        onFinish={handleFinish}
        onChange={persistSetup}
        onPauseToggle={() => void handlePauseToggle()}
        saving={saving}
        session={session}
        setup={setup}
      />
    )
  }

  return (
    <FocusSetupScreen
      channel={channel}
      error={error}
      onChange={persistSetup}
      onStart={intention => void handleStart(intention)}
      saving={saving}
      setup={setup}
    />
  )
}

type SetupControls = {
  setup: ChannelFocusSetup
  onChange: (setup: ChannelFocusSetup) => void
}

function RhythmControls({ setup, onChange }: SetupControls) {
  return (
    <div className="mt-3 grid grid-cols-2 gap-2">
      <StepCard
        label="集中"
        onMinus={() =>
          onChange({ ...setup, focusMinutes: stepMinutes(setup.focusMinutes, -FOCUS_MINUTE_STEP, FOCUS_MINUTE_RANGE) })
        }
        onPlus={() =>
          onChange({ ...setup, focusMinutes: stepMinutes(setup.focusMinutes, FOCUS_MINUTE_STEP, FOCUS_MINUTE_RANGE) })
        }
        value={`${setup.focusMinutes}分`}
      />
      <StepCard
        label="休憩"
        onMinus={() =>
          onChange({ ...setup, breakMinutes: stepMinutes(setup.breakMinutes, -BREAK_MINUTE_STEP, BREAK_MINUTE_RANGE) })
        }
        onPlus={() =>
          onChange({ ...setup, breakMinutes: stepMinutes(setup.breakMinutes, BREAK_MINUTE_STEP, BREAK_MINUTE_RANGE) })
        }
        value={`${setup.breakMinutes}分`}
      />
    </div>
  )
}

function FocusSetupScreen({
  channel, error, onChange, onStart, saving, setup,
}: SetupControls & {
  channel: Channel
  error: string | null
  onStart: (intention: string) => void
  saving: boolean
}) {
  const [intention, setIntention] = useState("")
  const sets = setCount(setup.dailyGoalMinutes, setup.focusMinutes)
  return (
    <main className="mx-auto w-full max-w-[720px] space-y-5 px-5 py-6 md:px-8">
      <Link className="inline-flex min-h-11 items-center gap-1 text-sm text-text-secondary" href={`/channels/${channel.slug}`}>
        <ChevronLeft aria-hidden className="h-4 w-4" />
        {channel.name}に戻る
      </Link>
      <h1 className="text-xl font-semibold text-text-primary">今回の集中を決める</h1>
      <FocusLine value={intention} onChange={setIntention} />
      <section>
        <h2 className="text-sm font-semibold text-text-primary">1セットの時間</h2>
        <RhythmControls setup={setup} onChange={onChange} />
      </section>
      <section className="rounded-xl bg-card p-4">
        <DailyFocusGoal minutes={setup.dailyGoalMinutes} onChange={dailyGoalMinutes => onChange({ ...setup, dailyGoalMinutes })} />
        <p className="mt-2 text-xs leading-5 text-text-secondary">
          休憩を除く合計です。1回{setup.focusMinutes}分なら、{sets}回で目標に届きます。
        </p>
      </section>
      {error && <p role="alert" className="text-sm text-status-failed">{error}</p>}
      <button
        className="action-primary w-full"
        disabled={saving || [...intention.trim()].length > 60}
        onClick={() => onStart(intention.trim())}
        type="button"
      >
        <Timer aria-hidden className="h-4 w-4" />
        この設定で集中を始める
      </button>
    </main>
  )
}

function FocusSessionScreen({
  channel, error, focusState, onChange, onFinish, onPauseToggle, saving, session, setup,
}: SetupControls & {
  channel: Channel
  error: string | null
  focusState: FocusState | null
  onFinish: (startBreak: boolean, note?: string) => void
  onPauseToggle: () => void
  saving: boolean
  session: FocusSession
}) {
  const confirm = useConfirmDialog()
  const [now, setNow] = useState(() => Date.now())
  const [finishMode, setFinishMode] = useState<"break" | "end" | null>(null)
  const [syncTime] = useState(() => Date.now())

  useEffect(() => {
    if (session.status !== "running") return
    const timer = window.setInterval(() => setNow(Date.now()), 1_000)
    return () => window.clearInterval(timer)
  }, [session.status])

  const liveIncrement = session.status === "running" ? Math.max(0, Math.floor((now - syncTime) / 1_000)) : 0
  const elapsedSeconds = session.elapsed_seconds + liveIncrement
  const overtimeSeconds = Math.max(0, elapsedSeconds - session.planned_seconds)
  const remainingSeconds = Math.max(0, session.planned_seconds - elapsedSeconds)
  const isOvertime = elapsedSeconds >= session.planned_seconds
  const plannedMinutes = Math.round(session.planned_seconds / 60)
  const paused = session.status === "paused"
  async function finish(mode: "break" | "end") {
    if (isOvertime) {
      setFinishMode(mode)
    } else if (await confirm({
      title: "途中で集中を終えますか？",
      description: "ここまでの集中時間は記録されます。チャンネルに完了ログは残りません。",
      confirmLabel: "集中を終える",
      tone: "default",
    })) {
      onFinish(false)
    }
  }

  if (finishMode) {
    return (
      <main className="mx-auto w-full max-w-md px-5 py-8">
        <section className="rounded-xl border border-border-default bg-card p-4">
          <FocusCompletion saving={saving} error={error} startBreak={finishMode === "break"}
            onCancel={() => setFinishMode(null)} onFinish={note => onFinish(finishMode === "break", note)} />
        </section>
      </main>
    )
  }

  const progress = Math.min(1, elapsedSeconds / Math.max(1, session.planned_seconds))
  const clockNow = new Date(now)
  const endAt = sessionEndAt(clockNow, remainingSeconds)
  const todaySeconds = focusState?.summary?.today_seconds ?? 0
  const daily = dailyFocusProgress({
    todaySeconds,
    sessionElapsedSeconds: Math.min(elapsedSeconds, session.planned_seconds),
    dailyGoalMinutes: setup.dailyGoalMinutes,
    focusMinutes: plannedMinutes,
  })

  return (
    <main
      className="mx-auto w-full max-w-lg px-5 pb-[calc(1.5rem+env(safe-area-inset-bottom))] pt-[calc(1.5rem+env(safe-area-inset-top))]"
    >
      <p className="text-xs font-semibold text-brand">もくもく作業部屋</p>
      <h1 className="mt-1 text-lg font-semibold text-text-primary">{channel.name}</h1>
      <section className="mt-4 rounded-2xl bg-card px-4 py-4">
        <p className="text-xs font-semibold text-text-muted">今日の宣言</p>
        <p className="mt-2 text-sm leading-6 text-text-secondary [overflow-wrap:anywhere]">
          {session.intention || channel.description || "宣言はまだありません。"}
        </p>
      </section>

      <div className="mt-4 flex flex-col items-center">
        <div className="relative grid aspect-square w-full max-w-[clamp(13rem,33dvh,17rem)] place-items-center">
          <svg aria-hidden className="absolute inset-0 h-full w-full -rotate-90" viewBox="0 0 120 120">
            <circle className="text-border-default" cx="60" cy="60" fill="none" r="54" stroke="currentColor" strokeWidth="3" />
            <circle
              className="text-brand transition-[stroke-dashoffset] duration-200"
              cx="60"
              cy="60"
              fill="none"
              pathLength="100"
              r="54"
              stroke="currentColor"
              strokeDasharray="100"
              strokeDashoffset={100 - progress * 100}
              strokeLinecap="round"
              strokeWidth="4"
            />
          </svg>
          <div className="text-center">
            <p className={`text-xs font-semibold ${isOvertime ? "text-status-pending" : "text-text-muted"}`}>
              {paused ? "一時停止中" : isOvertime ? "延長中" : "集中中"}
            </p>
            <p className="mt-2 font-mono text-5xl font-semibold tabular-nums text-text-primary">
              {isOvertime ? formatSignedTimer(overtimeSeconds) : formatCountdown(remainingSeconds)}
            </p>
            <p className="mt-2 text-xs text-text-muted">
              {isOvertime ? "予定時間を達成しました" : `今回の集中 ${plannedMinutes}分`}
            </p>
          </div>
        </div>

        {!isOvertime && !paused ? (
          <p className="mt-4 inline-flex items-center gap-1.5 text-xs text-text-muted">
            <Clock3 aria-hidden className="h-3.5 w-3.5" />
            現在 {formatClock(clockNow)}・{formatClock(endAt)}まで
          </p>
        ) : null}
      </div>

      <section aria-label="集中の操作" className="mt-5 space-y-4 rounded-2xl border border-border-default bg-card p-4">
        <div className="flex flex-wrap gap-2">
          <button
            className="action-primary min-h-11 flex-1 whitespace-nowrap"
            disabled={saving}
            onClick={onPauseToggle}
            type="button"
          >
            {paused ? <Play aria-hidden className="size-4" /> : <Pause aria-hidden className="size-4" />}
            {paused ? "再開" : "一時停止"}
          </button>
          <button
            className="action-secondary min-h-11 flex-1 whitespace-nowrap"
            disabled={saving}
            onClick={() => void finish("end")}
            type="button"
          >
            <Square aria-hidden className="size-4" />
            集中を終える
          </button>
          {isOvertime && (
            <button className="action-secondary min-h-11 w-full" disabled={saving} onClick={() => void finish("break")} type="button">
              休憩を始める
            </button>
          )}
        </div>
        {error && <p role="alert" className="text-sm text-status-failed">{error}</p>}
        <div className="border-t border-border-default pt-3">
          <DailyFocusGoal minutes={setup.dailyGoalMinutes} onChange={dailyGoalMinutes => onChange({ ...setup, dailyGoalMinutes })} />
          <p className="mt-1 text-xs text-text-secondary">
            今日の集中 {daily.todayMinutes}分 ・ {daily.remainingMinutes ? `あと${daily.remainingMinutes}分` : "目標達成"}
          </p>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-hover">
            <div className="h-full rounded-full bg-brand" style={{ width: `${Math.min(100, daily.todayMinutes / daily.goalMinutes * 100)}%` }} />
          </div>
        </div>
        <details className="border-t border-border-default">
          <summary className="min-h-11 cursor-pointer pt-3 text-sm text-text-secondary">
            次の集中 {setup.focusMinutes}分・休憩 {setup.breakMinutes}分を変更
          </summary>
          <RhythmControls setup={setup} onChange={onChange} />
        </details>
      </section>
      <p className="mt-3 text-center text-xs leading-5 text-text-muted">
        {isOvertime ? "休憩か終了でほかの画面に移れます。" : "ほかの画面に移るには集中を終えてください。"}
      </p>
      <FocusMembers members={focusState?.active_members ?? []} />

    </main>
  )
}

function BreakScreen({
  breakUntil,
  channel,
  error,
  onSkip,
}: {
  breakUntil: number
  channel: Channel
  error: string | null
  onSkip: () => void
}) {
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1_000)
    return () => window.clearInterval(timer)
  }, [])

  const remaining = Math.max(0, Math.ceil((breakUntil - now) / 1000))

  return (
    <main className="mx-auto flex min-h-[calc(100dvh-8rem)] w-full max-w-[720px] flex-col items-center px-5 py-6 md:px-8">
      <Link className="self-start text-sm text-text-secondary" href={`/channels/${channel.slug}`}>
        ← Channel
      </Link>
      <p className="mt-16 text-sm text-text-muted">{channel.name}</p>
      <h1 className="mt-2 text-xl font-semibold text-text-primary">休憩中</h1>
      <p className="mt-8 font-mono text-5xl font-semibold tabular-nums text-text-primary">
        {formatCountdown(remaining)}
      </p>
      {error ? <p className="mt-4 text-sm text-status-failed">{error}</p> : null}
      <button
        className="action-primary mt-auto w-full"
        onClick={onSkip}
        type="button"
      >
        {remaining === 0 ? "次の集中を整える" : "休憩を終えて次へ"}
      </button>
    </main>
  )
}

function StepCard({
  label,
  onMinus,
  onPlus,
  value,
}: {
  label: string
  onMinus: () => void
  onPlus: () => void
  value: string
}) {
  return (
    <div className="min-w-0 rounded-2xl bg-hover p-2 sm:p-4">
      <p className="text-sm text-text-muted">{label}</p>
      <p className="mt-2 text-3xl font-semibold tabular-nums text-text-primary">{value}</p>
      <div className="mt-3 flex flex-wrap gap-1">
        <StepButton label={`${label}を減らす`} onClick={onMinus}>
          <Minus className="h-4 w-4" />
        </StepButton>
        <StepButton label={`${label}を増やす`} onClick={onPlus}>
          +
        </StepButton>
      </div>
    </div>
  )
}

function StepButton({
  children,
  label,
  onClick,
}: {
  children: ReactNode
  label: string
  onClick: () => void
}) {
  return (
    <button
      aria-label={label}
      className="grid size-11 shrink-0 place-items-center rounded-full bg-card text-sm font-semibold text-text-primary"
      onClick={onClick}
      type="button"
    >
      {children}
    </button>
  )
}
