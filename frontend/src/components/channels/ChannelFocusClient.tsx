"use client"

import Link from "next/link"
import { useParams, useRouter } from "next/navigation"
import { useCallback, useEffect, useState, type ReactNode } from "react"
import {
  ChevronLeft,
  Clock3,
  Minus,
  MoreHorizontal,
  Pause,
  Play,
  Settings2,
  Square,
  Timer,
  Users,
  X,
} from "lucide-react"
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
  DAILY_GOAL_MINUTE_RANGE,
  DAILY_GOAL_MINUTE_STEP,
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
  const [editingSetup, setEditingSetup] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const activeSession = focusState?.active_session ?? null
  const session = activeSession?.channel?.slug === slug ? activeSession : null
  const refreshMembers = useCallback(() => {
    void fetchFocusState(slug, { includeSummary: false }).then(next => {
      // Keep the local clock and any unsent completion note mounted during polling.
      setFocusState(current => current && { ...current, active_members: next.active_members })
    }).catch((reason: unknown) => {
      if (reason instanceof ApiException && [401, 403, 404].includes(reason.status)) {
        setFocusState(null)
        setChannel(null)
        setError("チャンネルを表示できません")
      }
    })
  }, [slug])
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
      const next = await reload()
      setFocusState({ ...next, active_session: started })
      setBreakUntil(null)
      setEditingSetup(false)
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
      setMenuOpen(false)
      if (startBreak) {
        setBreakUntil(Date.now() + setup.breakMinutes * 60 * 1000)
        setFocusState(current => current && { ...current, active_session: null })
        void reload().catch(() => setError("今日の集中時間を更新できませんでした"))
      } else {
        router.push(`/channels/${slug}`)
      }
    } catch {
      setError("集中時間を保存できませんでした")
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

  if (session && !editingSetup) {
    return (
      <FocusSessionScreen
        key={`${session.id}:${session.status}:${session.elapsed_seconds}`}
        channel={channel}
        error={error}
        focusState={focusState}
        menuOpen={menuOpen}
        onCloseMenu={() => setMenuOpen(false)}
        onFinish={handleFinish}
        onEditSetup={() => {
          setMenuOpen(false)
          setEditingSetup(true)
        }}
        onOpenChannel={() => router.push(`/channels/${slug}`)}
        onOpenMenu={() => setMenuOpen(true)}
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
      onBack={session ? () => setEditingSetup(false) : undefined}
      onChange={persistSetup}
      onStart={intention => {
        if (session) {
          persistSetup(setup)
          setEditingSetup(false)
          return
        }
        void handleStart(intention)
      }}
      saving={saving}
      setup={setup}
      submitLabel={session ? "次回の集中に使う" : "この設定で集中を始める"}
    />
  )
}

function FocusSetupScreen({
  channel,
  error,
  onBack,
  onChange,
  onStart,
  saving,
  setup,
  submitLabel,
}: {
  channel: Channel
  error: string | null
  onBack?: () => void
  onChange: (setup: ChannelFocusSetup) => void
  onStart: (intention: string) => void
  saving: boolean
  setup: ChannelFocusSetup
  submitLabel: string
}) {
  const [intention, setIntention] = useState("")
  const sets = setCount(setup.dailyGoalMinutes, setup.focusMinutes)
  const backClassName =
    "inline-flex min-h-11 items-center gap-1 text-sm text-text-secondary transition-colors hover:text-text-primary"

  return (
    <main className="mx-auto flex min-h-[calc(100dvh-8rem)] w-full max-w-[720px] flex-col px-5 py-6 md:px-8">
      {onBack ? (
        <button className={backClassName} onClick={onBack} type="button">
          <ChevronLeft aria-hidden className="h-4 w-4" />
          集中を整える
        </button>
      ) : (
        <Link className={backClassName} href={`/channels/${channel.slug}`}>
          <ChevronLeft aria-hidden className="h-4 w-4" />
          集中を整える
        </Link>
      )}
      <p className="mt-5 text-sm text-text-muted">{channel.name}</p>
      <h1 className="mt-2 text-xl font-semibold text-text-primary">
        {onBack ? "次回の集中を決める" : "今回の集中を決める"}
      </h1>
      {!onBack && <div className="mt-4"><FocusLine value={intention} onChange={setIntention} /></div>}

      <h2 className="mt-8 text-sm font-semibold text-text-primary">1セットのリズム</h2>
      <div className="mt-3 grid grid-cols-2 gap-3">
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

      <h2 className="mt-8 text-sm font-semibold text-text-primary">今日の集中目標</h2>
      <div className="mt-3 rounded-2xl bg-card px-4 py-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-sm text-text-muted">合計集中時間</p>
            <p className="mt-2 text-3xl font-semibold tabular-nums text-text-primary">{setup.dailyGoalMinutes}分</p>
            <p className="mt-2 text-xs leading-5 text-text-muted">
              {setup.focusMinutes}分の集中を{sets}回、休憩は{setup.breakMinutes}分ずつ。
            </p>
          </div>
          <div className="flex shrink-0 gap-2">
            <StepButton
              label="目標を減らす"
              onClick={() =>
                onChange({
                  ...setup,
                  dailyGoalMinutes: stepMinutes(
                    setup.dailyGoalMinutes,
                    -DAILY_GOAL_MINUTE_STEP,
                    DAILY_GOAL_MINUTE_RANGE,
                  ),
                })
              }
            >
              <Minus className="h-4 w-4" />
            </StepButton>
            <StepButton
              label="目標を増やす"
              onClick={() =>
                onChange({
                  ...setup,
                  dailyGoalMinutes: stepMinutes(
                    setup.dailyGoalMinutes,
                    DAILY_GOAL_MINUTE_STEP,
                    DAILY_GOAL_MINUTE_RANGE,
                  ),
                })
              }
            >
              +
            </StepButton>
          </div>
        </div>
      </div>

      <p className="mt-4 text-xs leading-5 text-text-muted">
        このChannelの仲間は、同じ設定で協力に取り組めます。
      </p>

      {error ? <p className="mt-4 text-sm text-status-failed">{error}</p> : null}

      <button
        className="action-primary mt-auto w-full"
        disabled={saving || [...intention.trim()].length > 60}
        onClick={() => onStart(intention.trim())}
        type="button"
      >
        <Timer aria-hidden className="h-4 w-4" />
        {submitLabel}
      </button>
    </main>
  )
}

function FocusSessionScreen({
  channel,
  error,
  focusState,
  menuOpen,
  onCloseMenu,
  onFinish,
  onEditSetup,
  onOpenChannel,
  onOpenMenu,
  onPauseToggle,
  saving,
  session,
  setup,
}: {
  channel: Channel
  error: string | null
  focusState: FocusState | null
  menuOpen: boolean
  onCloseMenu: () => void
  onFinish: (startBreak: boolean, note?: string) => void
  onEditSetup: () => void
  onOpenChannel: () => void
  onOpenMenu: () => void
  onPauseToggle: () => void
  saving: boolean
  session: FocusSession
  setup: ChannelFocusSetup
}) {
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
  function finish(mode: "break" | "end") {
    onCloseMenu()
    if (isOvertime) setFinishMode(mode)
    else onFinish(mode === "break")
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
    focusMinutes: setup.focusMinutes,
  })

  return (
    <main
      className="relative mx-auto flex min-h-[calc(100dvh-8rem)] w-full max-w-[720px] flex-col px-5 py-6 md:px-8"
      style={
        isOvertime
          ? {
              backgroundImage:
                "linear-gradient(to right, color-mix(in srgb, var(--color-border-default) 55%, transparent) 1px, transparent 1px), linear-gradient(to bottom, color-mix(in srgb, var(--color-border-default) 55%, transparent) 1px, transparent 1px)",
              backgroundSize: "24px 24px",
            }
          : undefined
      }
    >
      <div className="flex items-center justify-between gap-3">
        <Link
          className="inline-flex min-h-11 items-center gap-1 text-sm text-text-secondary transition-colors hover:text-text-primary"
          href={`/channels/${channel.slug}`}
        >
          <ChevronLeft aria-hidden className="h-4 w-4" />
          集中する
        </Link>
        <button
          aria-label="集中のオプション"
          className="action-icon"
          onClick={onOpenMenu}
          type="button"
        >
          <MoreHorizontal className="h-5 w-5" />
        </button>
      </div>

      <p className="mt-6 text-[10px] font-semibold uppercase tracking-[0.16em] text-text-muted">Channel</p>
      <h1 className="mt-1 text-lg font-semibold text-text-primary">{channel.name}</h1>
      <section className="mt-4 rounded-2xl bg-card px-4 py-4">
        <p className="text-xs font-semibold text-text-muted">今日の宣言</p>
        <p className="mt-2 text-sm leading-6 text-text-secondary [overflow-wrap:anywhere]">
          {session.intention || channel.description || "宣言はまだありません。"}
        </p>
      </section>

      <div className="mt-8 flex flex-1 flex-col items-center">
        <div className="relative grid h-64 w-64 place-items-center">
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
              {isOvertime ? "目標を超えて集中中" : session.status === "paused" ? "一時停止中" : "FOCUS"}
            </p>
            <p className="mt-2 font-mono text-5xl font-semibold tabular-nums text-text-primary">
              {isOvertime ? formatSignedTimer(overtimeSeconds) : formatCountdown(remainingSeconds)}
            </p>
            <p className="mt-2 text-xs text-text-muted">
              {isOvertime ? "休憩は好きなタイミングで" : `${setup.focusMinutes}分の集中を続けています`}
            </p>
          </div>
        </div>

        {!isOvertime ? (
          <p className="mt-4 inline-flex items-center gap-1.5 text-xs text-text-muted">
            <Clock3 aria-hidden className="h-3.5 w-3.5" />
            現在 {formatClock(clockNow)}・{formatClock(endAt)}まで
          </p>
        ) : null}

        <button
          aria-label={session.status === "paused" ? "再開" : "一時停止"}
          className="mt-6 grid h-16 w-16 place-items-center rounded-full bg-brand text-brand-foreground transition-colors hover:bg-brand-hover disabled:opacity-40"
          disabled={saving}
          onClick={onPauseToggle}
          type="button"
        >
          {session.status === "paused" ? <Play className="h-6 w-6" /> : <Pause className="h-6 w-6" />}
        </button>
        <p className="mt-2 text-sm text-text-secondary">{session.status === "paused" ? "再開" : "一時停止"}</p>
        {isOvertime ? (
          <button
            className="action-secondary mt-3"
            disabled={saving}
            onClick={() => finish("break")}
            type="button"
          >
            休憩を始める
          </button>
        ) : null}
      </div>

      <section className="mt-8">
        <p className="text-sm font-semibold text-text-primary">
          今日の集中 {daily.todayMinutes} / {daily.goalMinutes}分
        </p>
        <p className="mt-1 text-xs text-text-muted">
          目標まであと{daily.remainingMinutes}分・{daily.totalSets}回中 {daily.currentSet}回目
        </p>
        <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-hover">
          <div
            className="h-full rounded-full bg-brand"
            style={{ width: `${Math.min(100, (daily.todayMinutes / Math.max(1, daily.goalMinutes)) * 100)}%` }}
          />
        </div>
      </section>

      {error ? <p className="mt-4 text-sm text-status-failed">{error}</p> : null}

      <button
        className="action-secondary mt-6"
        disabled={saving}
        onClick={() => finish("end")}
        type="button"
      >
        集中を終える
      </button>

      <FocusMembers members={focusState?.active_members ?? []} />

      {menuOpen ? (
        <div className="absolute inset-0 z-10 flex justify-end bg-overlay p-4">
          <section className="h-fit w-full max-w-xs rounded-2xl bg-card p-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-text-primary">集中のオプション</h2>
              <button aria-label="閉じる" className="action-icon" onClick={onCloseMenu} type="button">
                <X className="h-4 w-4" />
              </button>
            </div>
            <button
              className="mt-4 flex w-full items-start gap-3 rounded-xl px-2 py-3 text-left hover:bg-hover"
              type="button"
              onClick={onEditSetup}
            >
              <Settings2 className="mt-0.5 h-4 w-4 text-text-muted" />
              <span>
                <span className="block text-sm font-semibold text-text-primary">集中設定</span>
                <span className="mt-1 block text-xs text-text-muted">次回の集中から反映</span>
              </span>
            </button>
            <button
              className="flex w-full items-start gap-3 rounded-xl px-2 py-3 text-left hover:bg-hover"
              type="button"
              onClick={onOpenChannel}
            >
              <Users className="mt-0.5 h-4 w-4 text-text-muted" />
              <span>
                <span className="block text-sm font-semibold text-text-primary">チャンネルを確認</span>
                <span className="mt-1 block text-xs text-text-muted">みんなの宣言を見にいく</span>
              </span>
            </button>
            <button
              className="flex w-full items-start gap-3 rounded-xl px-2 py-3 text-left text-status-failed hover:bg-status-failed/10"
              disabled={saving}
              type="button"
              onClick={() => finish("end")}
            >
              <Square className="mt-0.5 h-4 w-4" />
              <span className="text-sm font-semibold">今回の集中を終える</span>
            </button>
          </section>
        </div>
      ) : null}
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
    <div className="rounded-2xl bg-card px-4 py-4">
      <p className="text-sm text-text-muted">{label}</p>
      <p className="mt-2 text-3xl font-semibold tabular-nums text-text-primary">{value}</p>
      <div className="mt-3 flex gap-2">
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
      className="grid size-11 shrink-0 place-items-center rounded-full bg-hover text-sm font-semibold text-text-primary"
      onClick={onClick}
      type="button"
    >
      {children}
    </button>
  )
}
