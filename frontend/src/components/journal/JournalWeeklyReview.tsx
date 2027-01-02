"use client"

import { ActionLabel, RetryLabel } from "@/components/common/ActionFeedback"
import { useEffect, useMemo, useRef, useState } from "react"
import {
  Bell,
  BellOff,
  FilePlus2,
  ChevronLeft,
  ChevronRight,
  Flame,
  Lock,
  Target,
} from "lucide-react"
import {
  fetchJournalReview,
  fetchJournalEntryDates,
  type JournalReview,
  type ReviewPeriod,
} from "@/lib/api/journal-entries"
import { useRouter } from "next/navigation"
import { ReviewActivity } from "@/components/journal/ReviewActivity"
import { createDocument } from "@/lib/api/documents"
import { projectGroups, reviewDraft } from "@/lib/home/journal-review"
import { formatFocusDuration } from "@/lib/me/overview"
import { readFreshBrowserSessionUserId, userFacingApiError } from "@/lib/api/client"
import type { JournalReminderPreference } from "@/components/journal/JournalReminderProvider"

const HISTORY_DAYS = 365

const DAY_KEY_FORMATTER = new Intl.DateTimeFormat("en-CA", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
})

const WEEK_RANGE_FORMATTER = new Intl.DateTimeFormat("ja-JP", {
  month: "short",
  day: "numeric",
})

const DAY_LABEL_FORMATTER = new Intl.DateTimeFormat("ja-JP", {
  month: "long",
  day: "numeric",
  weekday: "short",
})

function startOfDay(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate())
}

function addDays(date: Date, amount: number) {
  const next = new Date(date)
  next.setDate(next.getDate() + amount)
  return startOfDay(next)
}

function startOfWeek(date: Date) {
  const day = date.getDay()
  return addDays(date, day === 0 ? -6 : 1 - day)
}

function toDayKey(date: Date) {
  return DAY_KEY_FORMATTER.format(date)
}

function fromDayKey(value: string) {
  const [year, month, day] = value.split("-").map(Number)
  return new Date(year, month - 1, day)
}

function calculateStreak(recordedDates: string[], today: Date) {
  const recordedDays = new Set(recordedDates)
  let cursor = recordedDays.has(toDayKey(today)) ? today : addDays(today, -1)
  let streak = 0

  while (recordedDays.has(toDayKey(cursor))) {
    streak += 1
    cursor = addDays(cursor, -1)
  }

  return streak
}

export function JournalWeeklyReview({
  today,
  confirmLeave,
  dateSelectionDisabled,
  onSelectDate,
  reminder,
  reminderMessage,
  onReminderTimeChange,
  onToggleReminder,
}: {
  today: Date
  confirmLeave?: () => Promise<boolean>
  dateSelectionDisabled: boolean
  onSelectDate: (date: Date) => void
  reminder: JournalReminderPreference
  reminderMessage: string | null
  onReminderTimeChange: (time: string) => void
  onToggleReminder: () => void
}) {
  const router = useRouter()
  const [period, setPeriod] = useState<ReviewPeriod>("week")
  const [anchor, setAnchor] = useState(today)
  const monthly = period === "month"
  const start = monthly ? new Date(anchor.getFullYear(), anchor.getMonth(), 1) : startOfWeek(anchor)
  const end = monthly ? new Date(start.getFullYear(), start.getMonth() + 1, 0) : addDays(start, 6)
  const move = (n: number) => monthly ? new Date(start.getFullYear(), start.getMonth() + n, 1) : addDays(start, n * 7)
  const current = end >= today
  const historyStart = useMemo(() => addDays(today, -HISTORY_DAYS), [today])
  const [dates, setDates] = useState<string[]>()
  const [historyError, setHistoryError] = useState(false)
  const [revision, setRevision] = useState(0)
  const [result, setResult] = useState<{ key: string; review: JournalReview; owner: string }>()
  const [failure, setFailure] = useState<{ key: string; message: string }>()
  const [creating, setCreating] = useState(false)
  const creatingRef = useRef(false)
  const [createError, setCreateError] = useState("")
  const key = `${period}-${toDayKey(start)}-${revision}`
  const review = result?.key === key ? result.review : undefined
  const error = failure?.key === key ? failure.message : null
  const dateKey = toDayKey(start)
  const streak = dates ? calculateStreak(dates, today) : "…"
  const unit = monthly ? "月" : "週"
  const selectedPeriod = current ? "今" + unit : "この" + unit

  useEffect(() => {
    let cancelled = false
    fetchJournalEntryDates({ from: toDayKey(historyStart), to: toDayKey(today) })
      .then(next => {
        if (!cancelled) { setDates(next); setHistoryError(false) }
      })
      .catch(() => { if (!cancelled) setHistoryError(true) })
    return () => { cancelled = true }
  }, [today, historyStart, revision])

  useEffect(() => {
    let cancelled = false
    async function load() {
      try {
        const owner = await readFreshBrowserSessionUserId()
        if (!owner) throw new Error("ログイン状態を確認できませんでした")
        const next = await fetchJournalReview(period, dateKey, owner)
        if (cancelled) return
        if (await readFreshBrowserSessionUserId() !== owner) throw new Error("ログイン状態が変わりました")
        if (!cancelled) setResult({ key, review: next, owner })
      } catch (reason) {
        if (!cancelled) setFailure({ key, message: userFacingApiError(reason, "ふりかえりを読み込めませんでした") })
      }
    }
    void load()
    return () => { cancelled = true }
  }, [dateKey, key, period])

  function navigate(next: ReviewPeriod, date: Date) {
    setResult(undefined)
    setFailure(undefined)
    setCreateError("")
    setPeriod(next)
    setAnchor(date)
  }

  async function createDraft() {
    if (!result || !review || creatingRef.current) return
    creatingRef.current = true
    setCreating(true)
    setCreateError("")
    try {
      if (confirmLeave && !await confirmLeave()) {
        creatingRef.current = false
        setCreating(false)
        return
      }
      const document = await createDocument(reviewDraft(review), result.owner)
      router.push(`/documents/${document.id}/edit`)
    } catch (reason) {
      setCreateError(userFacingApiError(reason, "下書きを作成できませんでした"))
      creatingRef.current = false
      setCreating(false)
    }
  }

  const retry = () => setRevision(n => n + 1)
  const selectDay = (date: string) => onSelectDate(fromDayKey(date))
  const selectionDisabled = dateSelectionDisabled || creating

  return (
    <div className="min-w-0">
      <div className="flex items-center justify-between gap-2">
        <div className="inline-flex rounded-xl bg-secondary p-1" role="group" aria-label="集計期間">
          {(["week", "month"] as const).map(value => (
            <button key={value} type="button" disabled={creating} aria-pressed={value === period}
              onClick={() => { if (value !== period) navigate(value, today) }}
              className="min-h-11 rounded-lg px-5 text-sm font-semibold text-text-muted aria-pressed:bg-card aria-pressed:text-brand-light">
              {value === "week" ? "週次" : "月次"}
            </button>
          ))}
        </div>
        <span className="inline-flex items-center gap-1 text-xs text-text-muted"><Lock aria-hidden className="size-3" />非公開</span>
      </div>
      <header className="mt-3 flex flex-wrap items-center gap-1">
        <div className="mr-auto">
          <h1 className="text-base font-semibold text-text-primary md:text-xl">
            {monthly ? `${start.getFullYear()}年${start.getMonth() + 1}月` : `${WEEK_RANGE_FORMATTER.format(start)} — ${WEEK_RANGE_FORMATTER.format(end)}`}
          </h1>
          <p className="text-xs text-text-muted">{!monthly && `${start.getFullYear()}年・`}日本時間</p>
        </div>
        <div className="ml-auto flex items-center gap-1">
          <button aria-label={`前の${unit}`} className="action-icon" disabled={creating || move(-1) < historyStart} onClick={() => navigate(period, move(-1))} type="button"><ChevronLeft aria-hidden className="size-4" /></button>
          {!current && <button type="button" disabled={creating} onClick={() => navigate(period, today)} className="min-h-11 px-2 text-sm font-semibold text-brand-light">今{unit}へ</button>}
          <button aria-label={`次の${unit}`} className="action-icon" disabled={creating || current} onClick={() => navigate(period, move(1))} type="button"><ChevronRight aria-hidden className="size-4" /></button>
        </div>
      </header>

      {error ? (
        <div className="mt-4 rounded-xl border border-border-default bg-card p-4">
          <p role="alert" className="text-sm text-status-failed">{error}</p>
          <button type="button" className="action-secondary mt-3" onClick={retry}><RetryLabel /></button>
        </div>
      ) : !review ? (
        <div aria-label="ふりかえりを読み込み中" role="status" className="mt-4 space-y-4">
          <div className="h-32 animate-pulse rounded-xl bg-hover motion-reduce:animate-none" />
          <div className="h-52 animate-pulse rounded-xl bg-hover motion-reduce:animate-none" />
        </div>
      ) : (
        <div className="mt-4 space-y-5">
          <section className="rounded-2xl border border-border-default bg-card p-4 md:p-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-semibold text-text-primary">{selectedPeriod}の記録</h2>
              {historyError ? <button className="action-secondary" type="button" onClick={retry}>連続記録を再取得</button> :
                <span className="inline-flex items-center gap-1 text-xs text-text-secondary"><Flame className="size-4 text-status-pending" aria-hidden />連続記録 {streak}日</span>}
            </div>
            <dl className="mt-4 grid grid-cols-2 gap-2 md:grid-cols-4">
              {[
                ["完了タスク", `${review.tasks.completed_count}件`],
                ["集中時間", formatFocusDuration(review.focus.total_seconds)],
                ["記録した日", `${review.journal.recorded_day_count}日`],
                ["ドキュメント", `作成 ${review.documents.created_count}・更新 ${review.documents.updated_count}`],
              ].map(([label, value]) => (
                <div key={label} className="min-w-0 rounded-xl bg-secondary p-3">
                  <dt className="text-xs text-text-muted">{label}</dt>
                  <dd className={`mt-2 break-words font-semibold tabular-nums leading-7 text-text-primary ${label === "ドキュメント" ? "text-sm" : "text-xl"}`}>{value}</dd>
                </div>
              ))}
            </dl>
            <ReviewActivity review={review} onSelect={selectDay} disabled={selectionDisabled} />
          </section>

          <div>
            <button type="button" disabled={creating} aria-busy={creating} onClick={() => void createDraft()} className="action-primary w-full">
              <ActionLabel busy={creating} pendingText="作成中…" icon={<FilePlus2 aria-hidden className="size-4" />}>ふりかえりを Document にする</ActionLabel>
            </button>
            <p className="mt-2 text-center text-xs text-text-muted">集計・完了タスク・記録の見出しを下書きにします。</p>
            {createError && <p role="alert" className="mt-2 text-sm text-status-failed">{createError}</p>}
          </div>

          <section className="rounded-xl border border-border-default bg-card p-4">
            <h2 className="font-semibold text-text-primary">完了したタスク</h2>
            {!review.tasks.completed_count && <p className="mt-3 text-sm text-text-muted">この期間の完了タスクはありません。</p>}
            {review.tasks.truncated && <p className="mt-2 text-xs text-text-muted">内訳は全件、一覧は直近100件を表示しています。</p>}
            {projectGroups(review.tasks).map(group => (
              <details key={group.project_id ?? "none"} open className="mt-3 border-t border-border-default">
                <summary className="min-h-11 cursor-pointer break-words py-3 text-sm font-semibold text-text-secondary">{group.project_name}（{group.completed_count}件）</summary>
                <ul className="space-y-2 text-sm text-text-primary">
                  {group.items.map(task => <li key={task.id} className="flex gap-3"><time className="shrink-0 text-xs tabular-nums text-text-muted">{task.completed_on.slice(5).replace("-", "/")}</time><span className="min-w-0 break-words">{task.title}</span></li>)}
                </ul>
              </details>
            ))}
          </section>

          <section className="rounded-xl border border-border-default bg-card p-4">
            <h2 className="flex items-center gap-2 font-semibold text-text-primary"><Target className="size-4" aria-hidden />記録から見つけた目標候補</h2>
            {review.journal.goal_candidates.length ? review.journal.goal_candidates.map(goal => (
              <button className="block min-h-11 w-full break-words py-2 text-left text-sm text-text-secondary" key={goal.date + goal.text}
                type="button" disabled={selectionDisabled} onClick={() => selectDay(goal.date)}>
                <span className="mr-2 text-xs text-text-muted">{DAY_LABEL_FORMATTER.format(fromDayKey(goal.date))}</span>{goal.text}
              </button>
            )) : <p className="mt-3 text-sm text-text-muted">この期間には、目標として読める記述はまだありません。</p>}
          </section>

          <section>
            <h2 className="mb-2 font-semibold text-text-primary">ジャーナル（{review.journal.entry_count}件）</h2>
            {!review.journal.entry_count && <div className="rounded-xl border border-border-default bg-card p-5 text-center">
              <p className="text-sm text-text-secondary">{selectedPeriod}の記録はまだありません。</p>
              <button className="action-secondary mt-3" disabled={selectionDisabled} onClick={() => onSelectDate(today)} type="button">今日の気づきを書く</button>
            </div>}
            {review.journal.items.map(entry => (
              <button type="button" key={entry.id} onClick={() => selectDay(entry.entry_date)} disabled={selectionDisabled}
                className="block w-full break-words border-t border-border-default py-4 text-left text-sm hover:bg-hover">
                <span className="text-xs text-text-muted">{DAY_LABEL_FORMATTER.format(fromDayKey(entry.entry_date))}</span>
                {entry.title && <span className="mt-1 block font-semibold text-text-primary">{entry.title}</span>}
                <span className="mt-1 block whitespace-pre-wrap leading-6 text-text-secondary">{entry.excerpt}</span>
              </button>
            ))}
          </section>
        </div>
      )}

      <section aria-labelledby="journal-reminder-heading" className="mt-8 border-t border-border-default pt-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              {reminder.enabled ? <Bell aria-hidden className="h-4 w-4 text-text-secondary" /> : <BellOff aria-hidden className="h-4 w-4 text-text-secondary" />}
              <h2 id="journal-reminder-heading" className="text-[15px] font-semibold text-text-primary">記録リマインド</h2>
            </div>
            <p className="mt-2 max-w-xl text-sm leading-6 text-text-muted">
              指定時刻に1日1回お知らせします。プッシュ通知をオンにしている端末にも届きます。
            </p>
          </div>
          <button
            aria-pressed={reminder.enabled}
            className={`h-10 rounded-lg px-4 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50 ${reminder.enabled ? "bg-sidebar-active text-text-primary hover:bg-hover" : "bg-brand text-brand-foreground hover:bg-brand-hover"}`}
            onClick={onToggleReminder}
            type="button"
          >
            {reminder.enabled ? "オフにする" : "リマインドを使う"}
          </button>
        </div>
        <label className="mt-4 block max-w-48 text-xs font-semibold text-text-secondary" htmlFor="journal-reminder-time">
          通知時刻
          <input
            className="mt-2 h-10 w-full rounded-lg border border-border-default bg-secondary px-3 text-sm tabular-nums text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50 disabled:opacity-50"
            disabled={!reminder.enabled}
            id="journal-reminder-time"
            onChange={(event) => onReminderTimeChange(event.target.value)}
            type="time"
            value={reminder.time}
          />
        </label>
        {reminderMessage && <p className="mt-3 text-sm text-status-failed">{reminderMessage}</p>}
      </section>
    </div>
  )
}
