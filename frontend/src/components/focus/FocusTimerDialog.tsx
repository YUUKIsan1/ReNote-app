"use client"

import Link from "next/link"
import { useCallback, useEffect, useMemo, useState } from "react"
import { Check, Clock3, Flame, NotebookPen, Pause, Play, Square, StickyNote } from "lucide-react"
import { TaskDetailDialog } from "@/components/tasks/TaskDetailDialog"
import { useQuickMemo } from "@/components/memos/QuickMemoProvider"
import { fetchDashboardData } from "@/lib/api/dashboard"
import {
  completeFocusSession,
  fetchFocusState,
  pauseFocusSession,
  resumeFocusSession,
  startFocusSession,
} from "@/lib/api/focus"
import type { Channel } from "@/types/channel"
import type { DashboardTask } from "@/types/dashboard"
import type { FocusSession, FocusState } from "@/types/focus"

const DURATIONS = [25, 50] as const

export function FocusTimerDialog({
  channel,
  onClose,
  onStateChange,
}: {
  channel?: Channel
  onClose: () => void
  onStateChange?: (state: FocusState) => void
}) {
  const { openQuickMemo } = useQuickMemo()
  const [focusState, setFocusState] = useState<FocusState | null>(null)
  const [tasks, setTasks] = useState<DashboardTask[]>([])
  const [durationMinutes, setDurationMinutes] = useState<(typeof DURATIONS)[number]>(25)
  const [taskId, setTaskId] = useState("")
  const [syncTime, setSyncTime] = useState(() => Date.now())
  const [now, setNow] = useState(() => Date.now())
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [completedSeconds, setCompletedSeconds] = useState<number | null>(null)
  const session = focusState?.active_session ?? null
  const channelSlug = channel?.slug
  const includeSummary = true

  const reload = useCallback(async () => {
    const state = await fetchFocusState(channelSlug, { includeSummary })
    setFocusState(state)
    setSyncTime(Date.now())
    onStateChange?.(state)
    return state
  }, [channelSlug, includeSummary, onStateChange])

  useEffect(() => {
    let active = true
    fetchFocusState(channelSlug, { includeSummary })
      .then((state) => {
        if (!active) return
        setFocusState(state)
        setSyncTime(Date.now())
        onStateChange?.(state)
      })
      .catch((loadError: unknown) => {
        console.error("[focus] failed to load timer", loadError)
        if (active) setError("集中タイマーを読み込めませんでした")
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    fetchDashboardData()
      .then((dashboard) => {
        if (!active) return
        setTasks(dashboard.tasks.filter((task) => task.status !== "approved"))
      })
      .catch((dashboardError: unknown) => {
        console.warn("[focus] failed to load task choices", dashboardError)
      })

    return () => {
      active = false
    }
  }, [channelSlug, includeSummary, onStateChange])

  useEffect(() => {
    if (session?.status !== "running") return
    const timer = window.setInterval(() => setNow(Date.now()), 1_000)
    return () => window.clearInterval(timer)
  }, [session?.status])

  const elapsedSeconds = useMemo(() => {
    if (!session) return 0
    const liveIncrement = session.status === "running" ? Math.max(0, Math.floor((now - syncTime) / 1_000)) : 0
    return Math.min(session.planned_seconds, session.elapsed_seconds + liveIncrement)
  }, [now, session, syncTime])
  const remainingSeconds = session ? Math.max(0, session.planned_seconds - elapsedSeconds) : 0

  useEffect(() => {
    if (!session || session.status !== "running" || remainingSeconds > 0 || saving) return
    void handleComplete()
    // handleComplete intentionally uses the current session snapshot.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [remainingSeconds, session?.id, session?.status])

  async function handleStart() {
    if (saving) return
    setSaving(true)
    setError(null)
    try {
      const started = await startFocusSession({
        planned_seconds: durationMinutes * 60,
        channel_id: channel?.id,
        task_id: taskId || undefined,
      })
      const next = await fetchFocusState(channelSlug, { includeSummary })
      next.active_session = started
      setFocusState(next)
      setSyncTime(Date.now())
      setNow(Date.now())
      onStateChange?.(next)
    } catch (startError) {
      console.error("[focus] failed to start", startError)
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
      const updated = session.status === "paused"
        ? await resumeFocusSession(session.id)
        : await pauseFocusSession(session.id)
      setFocusState((current) => current && { ...current, active_session: updated })
      setSyncTime(Date.now())
      setNow(Date.now())
    } catch (pauseError) {
      console.error("[focus] failed to toggle pause", pauseError)
      setError("タイマーを更新できませんでした")
    } finally {
      setSaving(false)
    }
  }

  async function handleComplete() {
    if (!session || saving) return
    setSaving(true)
    setError(null)
    const seconds = elapsedSeconds
    try {
      await completeFocusSession(session.id)
      const next = await reload()
      setFocusState(next)
      setCompletedSeconds(seconds)
    } catch (completeError) {
      console.error("[focus] failed to complete", completeError)
      setError("集中時間を保存できませんでした")
    } finally {
      setSaving(false)
    }
  }

  return (
    <TaskDetailDialog onClose={onClose} presentation="modal" title="Focus">
      <div className="relative min-h-[560px] overflow-hidden rounded-lg border border-border-default bg-card">
        <div aria-hidden className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_50%_42%,rgba(94,106,210,0.18),transparent_46%)]" />
        <div className="relative flex min-h-[560px] flex-col items-center justify-center px-4 py-8 sm:px-8">
          {loading ? (
            <p className="text-sm text-text-muted">集中タイマーを読み込み中…</p>
          ) : session ? (
            <ActiveTimer
              clockToggleEnabled={Boolean(channel ?? session.channel)}
              elapsedSeconds={elapsedSeconds}
              onComplete={handleComplete}
              onPauseToggle={handlePauseToggle}
              onQuickMemo={openQuickMemo}
              remainingSeconds={remainingSeconds}
              saving={saving}
              session={session}
            />
          ) : completedSeconds !== null ? (
            <FocusCompleted
              elapsedSeconds={completedSeconds}
              onClose={onClose}
              onQuickMemo={openQuickMemo}
              onRestart={() => setCompletedSeconds(null)}
              streak={focusState?.summary?.streak ?? 0}
            />
          ) : (
            <FocusSetup
              channel={channel}
              durationMinutes={durationMinutes}
              onDurationChange={setDurationMinutes}
              onStart={handleStart}
              onTaskChange={setTaskId}
              saving={saving}
              streak={focusState?.summary?.streak ?? 0}
              taskId={taskId}
              tasks={tasks}
            />
          )}
          {error && <p className="relative mt-5 text-sm text-status-failed" role="alert">{error}</p>}
        </div>
      </div>
    </TaskDetailDialog>
  )
}

function FocusSetup({
  channel,
  durationMinutes,
  onDurationChange,
  onStart,
  onTaskChange,
  saving,
  streak,
  taskId,
  tasks,
}: {
  channel?: Channel
  durationMinutes: (typeof DURATIONS)[number]
  onDurationChange: (value: (typeof DURATIONS)[number]) => void
  onStart: () => void
  onTaskChange: (value: string) => void
  saving: boolean
  streak: number
  taskId: string
  tasks: DashboardTask[]
}) {
  return (
    <div className="w-full max-w-lg">
      <div className="text-center">
        <span className="mx-auto grid h-12 w-12 place-items-center rounded-full border border-border-default bg-primary text-brand">
          <Clock3 aria-hidden className="h-5 w-5" />
        </span>
        <h2 className="mt-4 text-xl font-semibold text-text-primary">今やることを一つに絞る</h2>
        <p className="mt-2 text-sm leading-6 text-text-secondary">
          {channel ? `#${channel.name} の仲間と集中時間を共有します。` : "個人の集中時間として記録します。"}
        </p>
        {streak > 0 && (
          <p className="mt-3 inline-flex items-center gap-1.5 text-xs font-semibold text-text-secondary">
            <Flame aria-hidden className="h-4 w-4 text-status-pending" />
            連続 {streak}日
          </p>
        )}
      </div>

      <fieldset className="mt-8">
        <legend className="text-xs font-semibold text-text-secondary">集中時間</legend>
        <div className="mt-2 grid grid-cols-2 gap-2">
          {DURATIONS.map((minutes) => (
            <button
              aria-pressed={durationMinutes === minutes}
              className={`h-11 rounded-lg border text-sm font-semibold transition-colors ${
                durationMinutes === minutes
                  ? "border-brand/50 bg-brand-muted text-text-primary"
                  : "border-border-default bg-primary text-text-secondary hover:bg-hover hover:text-text-primary"
              }`}
              key={minutes}
              onClick={() => onDurationChange(minutes)}
              type="button"
            >
              {minutes}分
            </button>
          ))}
        </div>
      </fieldset>

      <label className="mt-5 block">
        <span className="text-xs font-semibold text-text-secondary">対象タスク（任意）</span>
        <select
          className="mt-2 h-11 w-full rounded-lg border border-border-default bg-primary px-3 text-sm text-text-primary outline-none focus:border-brand/60 focus:ring-2 focus:ring-brand/20"
          onChange={(event) => onTaskChange(event.target.value)}
          value={taskId}
        >
          <option value="">タスクを指定せず集中する</option>
          {tasks.map((task) => <option key={task.id} value={task.id}>{task.title}</option>)}
        </select>
      </label>

      <button
        className="mt-6 inline-flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-brand px-4 text-sm font-semibold text-brand-foreground transition-colors hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-50"
        disabled={saving}
        onClick={onStart}
        type="button"
      >
        <Play aria-hidden className="h-4 w-4" />
        {saving ? "開始中…" : "Focusを開始"}
      </button>
    </div>
  )
}

function FocusCompleted({
  elapsedSeconds,
  onClose,
  onQuickMemo,
  onRestart,
  streak,
}: {
  elapsedSeconds: number
  onClose: () => void
  onQuickMemo: () => void
  onRestart: () => void
  streak: number
}) {
  const minutes = Math.max(1, Math.round(elapsedSeconds / 60))
  const outlineButton =
    "inline-flex h-11 w-full items-center justify-center gap-2 rounded-lg border border-border-default px-4 text-sm font-semibold text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"

  return (
    <div className="w-full max-w-lg text-center">
      <span className="mx-auto grid h-12 w-12 place-items-center rounded-full border border-brand/50 bg-brand-muted text-brand">
        <Check aria-hidden className="h-5 w-5" />
      </span>
      <h2 className="mt-4 text-xl font-semibold text-text-primary">{minutes}分の集中を記録しました</h2>
      <p className="mt-2 text-sm leading-6 text-text-secondary">気づきがあれば、いまのうちに残しておけます。</p>
      {streak > 0 && (
        <p className="mt-3 inline-flex items-center gap-1.5 text-sm font-semibold text-text-primary">
          <Flame aria-hidden className="h-4 w-4 text-status-pending" />
          連続 {streak}日
        </p>
      )}

      <div className="mt-8 grid gap-2">
        <Link
          className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-brand px-4 text-sm font-semibold text-brand-foreground transition-colors hover:bg-brand-hover"
          href="/journal"
          onClick={onClose}
        >
          <NotebookPen aria-hidden className="h-4 w-4" />
          今日のジャーナルを書く
        </Link>
        <button className={outlineButton} onClick={onQuickMemo} type="button">
          <StickyNote aria-hidden className="h-4 w-4" />
          クイックメモを残す
        </button>
        <button className={outlineButton} onClick={onRestart} type="button">
          <Play aria-hidden className="h-4 w-4" />
          もう一度Focusする
        </button>
      </div>
      <button
        className="mt-4 inline-flex h-9 items-center rounded-md px-3 text-sm text-text-muted transition-colors hover:bg-hover hover:text-text-primary"
        onClick={onClose}
        type="button"
      >
        閉じる
      </button>
    </div>
  )
}

function ActiveTimer({
  clockToggleEnabled,
  elapsedSeconds,
  onComplete,
  onPauseToggle,
  onQuickMemo,
  remainingSeconds,
  saving,
  session,
}: {
  clockToggleEnabled: boolean
  elapsedSeconds: number
  onComplete: () => void
  onPauseToggle: () => void
  onQuickMemo: () => void
  remainingSeconds: number
  saving: boolean
  session: FocusSession
}) {
  const [showCurrentTime, setShowCurrentTime] = useState(false)
  const [clockNow, setClockNow] = useState(() => new Date())
  const progress = session.planned_seconds === 0 ? 0 : elapsedSeconds / session.planned_seconds
  const minutes = Math.floor(remainingSeconds / 60).toString().padStart(2, "0")
  const seconds = (remainingSeconds % 60).toString().padStart(2, "0")
  const currentTime = `${clockNow.getHours().toString().padStart(2, "0")}:${clockNow.getMinutes().toString().padStart(2, "0")}`

  useEffect(() => {
    if (!showCurrentTime) return

    const clock = window.setInterval(() => setClockNow(new Date()), 1_000)
    return () => window.clearInterval(clock)
  }, [showCurrentTime])

  function toggleTimeDisplay() {
    if (!showCurrentTime) setClockNow(new Date())
    setShowCurrentTime((current) => !current)
  }

  const readout = (
    <>
      <span className="block text-[10px] font-semibold uppercase tracking-[0.16em] text-text-muted">
        {showCurrentTime
          ? "現在時刻 · タップで残り時間"
          : clockToggleEnabled
            ? "残り時間 · タップで現在時刻"
            : "残り時間"}
      </span>
      <span
        aria-hidden={clockToggleEnabled ? true : undefined}
        className="mt-2 block font-mono text-6xl font-semibold tabular-nums text-text-primary sm:text-7xl"
      >
        {showCurrentTime ? currentTime : `${minutes}:${seconds}`}
      </span>
    </>
  )

  return (
    <div className="flex w-full max-w-xl flex-col items-center text-center">
      <p className="text-xs font-semibold uppercase tracking-[0.16em] text-text-muted">
        {session.status === "paused" ? "PAUSED" : "FOCUSING"}
      </p>
      <div className="relative mt-6 grid h-72 w-72 place-items-center sm:h-80 sm:w-80">
        <svg aria-hidden className="absolute inset-0 h-full w-full -rotate-90" viewBox="0 0 120 120">
          <circle cx="60" cy="60" fill="none" r="54" stroke="currentColor" strokeWidth="2" className="text-border-default" />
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
            strokeWidth="3"
          />
        </svg>
        <div className="grid place-items-center">
          {clockToggleEnabled ? (
            <button
              aria-label={showCurrentTime ? `現在時刻${currentTime}。残り時間に戻す` : `残り${minutes}分${seconds}秒。現在時刻を表示`}
              aria-pressed={showCurrentTime}
              className="cursor-pointer rounded-lg px-3 py-2 transition-colors hover:bg-hover/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
              onClick={toggleTimeDisplay}
              type="button"
            >
              {readout}
            </button>
          ) : (
            <p aria-label={`残り${minutes}分${seconds}秒`}>{readout}</p>
          )}
          <p className="mx-auto mt-4 max-w-52 truncate text-sm text-text-secondary">
            {session.task?.title ?? session.channel?.name ?? "Solo focus"}
          </p>
        </div>
      </div>

      <div className="mt-6 flex items-center gap-3">
        <button
          aria-label={session.status === "paused" ? "再開" : "一時停止"}
          className="grid h-12 w-12 place-items-center rounded-full border border-border-default bg-primary text-text-primary transition-colors hover:bg-hover disabled:opacity-50"
          disabled={saving}
          onClick={onPauseToggle}
          type="button"
        >
          {session.status === "paused" ? <Play aria-hidden className="h-5 w-5" /> : <Pause aria-hidden className="h-5 w-5" />}
        </button>
        <button
          aria-label="集中を終了して記録する"
          className="grid h-12 w-12 place-items-center rounded-full border border-status-failed/40 bg-status-failed/10 text-status-failed transition-colors hover:bg-status-failed/20 disabled:opacity-50"
          disabled={saving}
          onClick={onComplete}
          type="button"
        >
          {remainingSeconds === 0 ? <Check aria-hidden className="h-5 w-5" /> : <Square aria-hidden className="h-4 w-4" />}
        </button>
      </div>

      <button
        className="mt-6 inline-flex h-9 items-center gap-2 rounded-md px-3 text-sm text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
        onClick={onQuickMemo}
        type="button"
      >
        <StickyNote aria-hidden className="h-4 w-4" />
        クイックメモ
      </button>
    </div>
  )
}
