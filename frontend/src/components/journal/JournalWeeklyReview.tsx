"use client"

import { useEffect, useMemo, useState } from "react"
import {
  Bell,
  BellOff,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Flame,
  Lock,
  Target,
} from "lucide-react"
import {
  fetchJournalEntries,
  fetchJournalEntryDates,
  type JournalEntry,
} from "@/lib/api/journal-entries"
import { userFacingApiError } from "@/lib/api/client"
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

type GoalCandidate = {
  date: string
  text: string
}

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

function detectGoalCandidates(entries: JournalEntry[]): GoalCandidate[] {
  const goalPattern =
    /(目標|今週|来週|続けたい|継続する|習慣|達成したい|取り組みたい|改善したい|始めたい|やりたい|実行する|挑戦する)/
  const seen = new Set<string>()
  const candidates: GoalCandidate[] = []

  for (const entry of entries) {
    const text = [entry.title, entry.body].filter(Boolean).join("。")
    const sentences = text.split(/[\n。！？!?]+/)

    for (const sentence of sentences) {
      const normalized = sentence.replace(/\s+/g, " ").trim()
      if (!goalPattern.test(normalized) || normalized.length < 4 || seen.has(normalized)) continue

      seen.add(normalized)
      candidates.push({ date: entry.entry_date, text: normalized.slice(0, 120) })
      if (candidates.length === 3) return candidates
    }
  }

  return candidates
}

export function JournalWeeklyReview({
  today,
  dateSelectionDisabled,
  onSelectDate,
  reminder,
  reminderMessage,
  onReminderTimeChange,
  onToggleReminder,
}: {
  today: Date
  dateSelectionDisabled: boolean
  onSelectDate: (date: Date) => void
  reminder: JournalReminderPreference
  reminderMessage: string | null
  onReminderTimeChange: (time: string) => void
  onToggleReminder: () => void
}) {
  const currentWeekStart = useMemo(() => startOfWeek(today), [today])
  const historyStart = useMemo(() => addDays(today, -HISTORY_DAYS), [today])
  const earliestWeekStart = useMemo(() => {
    const weekStart = startOfWeek(historyStart)
    return weekStart < historyStart ? addDays(weekStart, 7) : weekStart
  }, [historyStart])
  const [weekStart, setWeekStart] = useState(currentWeekStart)
  const [weekEntries, setWeekEntries] = useState<JournalEntry[]>([])
  const [recordedDates, setRecordedDates] = useState<string[]>([])
  const [weekLoading, setWeekLoading] = useState(true)
  const [historyLoading, setHistoryLoading] = useState(true)
  const [weekError, setWeekError] = useState<string | null>(null)
  const [historyError, setHistoryError] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const loading = weekLoading || historyLoading
  const error = weekError ?? historyError

  const weekDays = useMemo(
    () => Array.from({ length: 7 }, (_, index) => addDays(weekStart, index)),
    [weekStart],
  )
  const weekEnd = weekDays[6]
  const entriesByDay = useMemo(() => {
    const grouped = new Map<string, JournalEntry[]>()
    for (const entry of weekEntries) {
      const current = grouped.get(entry.entry_date) ?? []
      current.push(entry)
      grouped.set(entry.entry_date, current)
    }
    return grouped
  }, [weekEntries])
  const recordedDayCount = entriesByDay.size
  const streak = useMemo(() => calculateStreak(recordedDates, today), [recordedDates, today])
  const goalCandidates = useMemo(() => detectGoalCandidates(weekEntries), [weekEntries])
  const isCurrentWeek = toDayKey(weekStart) === toDayKey(currentWeekStart)
  const canGoBack = weekStart > earliestWeekStart

  useEffect(() => {
    let cancelled = false

    async function loadHistory() {
      setHistoryLoading(true)
      setHistoryError(null)
      try {
        const next = await fetchJournalEntryDates({
          from: toDayKey(historyStart),
          to: toDayKey(today),
        })
        if (!cancelled) setRecordedDates(next)
      } catch (loadError) {
        if (!cancelled) {
          setHistoryError(userFacingApiError(loadError, "週次レビューを読み込めませんでした"))
          setRecordedDates([])
        }
      } finally {
        if (!cancelled) setHistoryLoading(false)
      }
    }

    void loadHistory()
    return () => {
      cancelled = true
    }
  }, [historyStart, reloadKey, today])

  useEffect(() => {
    let cancelled = false

    async function loadWeekEntries() {
      setWeekLoading(true)
      setWeekError(null)
      try {
        const next = await fetchJournalEntries({
          from: toDayKey(weekStart),
          to: toDayKey(weekEnd),
        })
        if (!cancelled) setWeekEntries(next)
      } catch (loadError) {
        if (!cancelled) {
          setWeekError(userFacingApiError(loadError, "週次レビューを読み込めませんでした"))
          setWeekEntries([])
        }
      } finally {
        if (!cancelled) setWeekLoading(false)
      }
    }

    void loadWeekEntries()
    return () => {
      cancelled = true
    }
  }, [reloadKey, weekEnd, weekStart])

  return (
    <div>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-base font-semibold text-text-primary md:text-xl">
            {WEEK_RANGE_FORMATTER.format(weekStart)} — {WEEK_RANGE_FORMATTER.format(weekEnd)}
          </h1>
          <span className="mt-1 inline-flex items-center gap-1 text-xs text-text-muted">
            <Lock aria-hidden className="h-3 w-3" />
            非公開
          </span>
        </div>
        <div className="ml-auto flex items-center gap-1">
          <button
            aria-label="前の週"
            className="grid h-10 w-10 place-items-center rounded-lg text-text-secondary transition-colors hover:bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50 disabled:cursor-not-allowed disabled:opacity-30"
            disabled={!canGoBack}
            onClick={() => setWeekStart((current) => addDays(current, -7))}
            type="button"
          >
            <ChevronLeft aria-hidden className="h-4 w-4" />
          </button>
          {!isCurrentWeek && (
            <button
              className="h-10 rounded-lg px-3 text-sm font-medium text-text-secondary transition-colors hover:bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50"
              onClick={() => setWeekStart(currentWeekStart)}
              type="button"
            >
              今週へ
            </button>
          )}
          <button
            aria-label="次の週"
            className="grid h-10 w-10 place-items-center rounded-lg text-text-secondary transition-colors hover:bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50 disabled:cursor-not-allowed disabled:opacity-30"
            disabled={isCurrentWeek}
            onClick={() => setWeekStart((current) => addDays(current, 7))}
            type="button"
          >
            <ChevronRight aria-hidden className="h-4 w-4" />
          </button>
        </div>
      </header>

      {loading ? (
        <div aria-label="週次レビューを読み込み中" className="mt-6 space-y-4">
          <div className="h-24 animate-pulse rounded-lg bg-hover motion-reduce:animate-none" />
          <div className="h-40 animate-pulse rounded-lg bg-hover motion-reduce:animate-none" />
        </div>
      ) : error ? (
        <div className="mt-6 rounded-lg border border-border-default bg-card p-5">
          <p className="text-sm text-status-failed">{error}</p>
          <button
            className="mt-4 h-10 rounded-lg border border-border-default px-4 text-sm font-medium text-text-primary transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50"
            onClick={() => setReloadKey((key) => key + 1)}
            type="button"
          >
            再読み込み
          </button>
        </div>
      ) : (
        <>
          <section aria-labelledby="weekly-summary-heading" className="mt-6 rounded-lg border border-border-default bg-card p-5 shadow-sm">
            <div className="flex items-center gap-2">
              <CalendarDays aria-hidden className="h-4 w-4 text-text-secondary" />
              <h2 id="weekly-summary-heading" className="text-[15px] font-semibold text-text-primary">
                今週の記録
              </h2>
            </div>
            <div className="mt-5 grid grid-cols-3 gap-4">
              <div>
                <p className="text-2xl font-semibold tabular-nums text-text-primary">{recordedDayCount}<span className="ml-1 text-sm font-medium text-text-muted">/ 7日</span></p>
                <p className="mt-1 text-xs text-text-muted">書いた日</p>
              </div>
              <div>
                <p className="text-2xl font-semibold tabular-nums text-text-primary">{weekEntries.length}</p>
                <p className="mt-1 text-xs text-text-muted">記録</p>
              </div>
              <div>
                <p className="inline-flex items-center gap-1.5 text-2xl font-semibold tabular-nums text-text-primary">
                  <Flame aria-hidden className="h-5 w-5 text-status-pending" />
                  {streak}<span className="text-sm font-medium text-text-muted">日</span>
                </p>
                <p className="mt-1 text-xs text-text-muted">連続記録</p>
              </div>
            </div>
            <div className="mt-5 grid grid-cols-7 gap-2" aria-label="週の記録状況">
              {weekDays.map((date) => {
                const key = toDayKey(date)
                const count = entriesByDay.get(key)?.length ?? 0
                return (
                  <button
                    aria-label={`${DAY_LABEL_FORMATTER.format(date)}、${count}件`}
                    className="flex min-w-0 flex-col items-center gap-2 rounded-lg py-2 text-xs text-text-muted transition-colors enabled:hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50 disabled:cursor-wait disabled:opacity-40"
                    key={key}
                    disabled={dateSelectionDisabled}
                    onClick={() => onSelectDate(date)}
                    type="button"
                  >
                    <span>{new Intl.DateTimeFormat("ja-JP", { weekday: "narrow" }).format(date)}</span>
                    <span className={`grid h-8 w-8 place-items-center rounded-full tabular-nums ${count > 0 ? "bg-brand text-brand-foreground" : "bg-secondary text-text-secondary"}`}>
                      {date.getDate()}
                    </span>
                  </button>
                )
              })}
            </div>
          </section>

          <section aria-labelledby="goal-candidates-heading" className="mt-6 rounded-lg border border-border-default bg-card p-5 shadow-sm">
            <div className="flex items-center gap-2">
              <Target aria-hidden className="h-4 w-4 text-text-secondary" />
              <h2 id="goal-candidates-heading" className="text-[15px] font-semibold text-text-primary">
                記録から見つけた目標候補
              </h2>
            </div>
            <p className="mt-2 text-sm leading-6 text-text-muted">明示的に書いた目標や、続けたいことだけを拾っています。</p>
            {goalCandidates.length > 0 ? (
              <ul className="mt-4 divide-y divide-border-default">
                {goalCandidates.map((candidate) => (
                  <li className="py-3" key={`${candidate.date}:${candidate.text}`}>
                    <button
                      className="w-full text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50 disabled:cursor-wait disabled:opacity-40"
                      disabled={dateSelectionDisabled}
                      onClick={() => onSelectDate(fromDayKey(candidate.date))}
                      type="button"
                    >
                      <span className="text-xs text-text-muted">{DAY_LABEL_FORMATTER.format(fromDayKey(candidate.date))}</span>
                      <span className="mt-1 block text-sm leading-6 text-text-primary">{candidate.text}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-4 text-sm text-text-muted">この週には、目標として読める記述はまだありません。</p>
            )}
          </section>

          <section aria-labelledby="weekly-entries-heading" className="mt-8">
            <h2 id="weekly-entries-heading" className="text-xs font-semibold uppercase tracking-[0.14em] text-text-muted">
              1週間の振り返り
            </h2>
            {weekEntries.length === 0 ? (
              <div className="mt-4 rounded-lg border border-border-default bg-card p-6 text-center">
                <p className="text-sm text-text-secondary">この週の記録はまだありません。</p>
                <button
                  className="mt-4 h-10 rounded-lg bg-brand px-4 text-sm font-semibold text-brand-foreground transition-colors enabled:hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50 disabled:cursor-wait disabled:opacity-40"
                  disabled={dateSelectionDisabled}
                  onClick={() => onSelectDate(today)}
                  type="button"
                >
                  今日の気づきを書く
                </button>
              </div>
            ) : (
              <div className="mt-3 space-y-4">
                {weekDays.map((date) => {
                  const key = toDayKey(date)
                  const dayEntries = entriesByDay.get(key)
                  if (!dayEntries?.length) return null

                  return (
                    <article className="rounded-lg border border-border-default bg-card p-5 shadow-sm" key={key}>
                      <button
                        className="flex w-full items-center justify-between gap-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50 disabled:cursor-wait disabled:opacity-40"
                        disabled={dateSelectionDisabled}
                        onClick={() => onSelectDate(date)}
                        type="button"
                      >
                        <h3 className="text-sm font-semibold text-text-primary">{DAY_LABEL_FORMATTER.format(date)}</h3>
                        <span className="text-xs tabular-nums text-text-muted">{dayEntries.length}件</span>
                      </button>
                      <div className="mt-3 divide-y divide-border-default">
                        {dayEntries.map((entry) => (
                          <div className="py-3 first:pt-0 last:pb-0" key={entry.id}>
                            {entry.title && <p className="text-sm font-semibold text-text-primary">{entry.title}</p>}
                            <p className={`${entry.title ? "mt-1" : ""} whitespace-pre-wrap text-sm leading-7 text-text-secondary`}>
                              {entry.body}
                            </p>
                          </div>
                        ))}
                      </div>
                    </article>
                  )
                })}
              </div>
            )}
          </section>
        </>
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
