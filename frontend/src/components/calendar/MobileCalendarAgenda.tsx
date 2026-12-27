"use client"

import { LoadingRows } from "@/components/common/LoadingRows"
import Link from "next/link"
import { useEffect, useState } from "react"
import { ChevronLeft, ChevronRight } from "lucide-react"
import { MonthCalendar } from "@/components/calendar/MonthCalendar"
import type { apiFetch } from "@/lib/api/client"
import { fetchJournalEntryCounts } from "@/lib/api/journal-entries"
import { WEEKDAY_LABELS, addDays, addMonths, clampDayToMonth, dateFromKey, dayKey } from "@/lib/calendar/dates"
import {
  calendarEventKind,
  journalDayLinkLabel,
  scheduleHeading,
  startOfWeek,
  weekDays,
} from "@/lib/calendar/mobile-agenda"
import { eventClockLabelOnDay } from "@/lib/calendar/timeline"
import type { CalendarEventItem } from "@/types/calendar"

const MONTH_LABEL = new Intl.DateTimeFormat("ja-JP", { year: "numeric", month: "long" })

export type MobileCalendarMode = "week" | "month"

function eventTimeLabel(event: CalendarEventItem, day: Date) {
  if (event.source === "holiday") return "終日"
  return eventClockLabelOnDay(event.start_at, event.end_at, day)
}

function ScheduleRow({
  day,
  event,
  onOpenEvent,
}: {
  day: Date
  event: CalendarEventItem
  onOpenEvent: (event: CalendarEventItem) => void
}) {
  const kind = calendarEventKind(event)
  const body = (
    <>
      <span className="w-16 shrink-0 pt-0.5 text-xs font-semibold tabular-nums text-text-secondary">
        {eventTimeLabel(event, day)}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-semibold text-text-primary">{event.title}</span>
        <span className="mt-1 block text-xs text-text-muted">{kind}</span>
      </span>
    </>
  )
  const className =
    "flex min-h-11 w-full items-start gap-3 rounded-md border border-border-default bg-card px-3 py-3 text-left outline-none transition-colors hover:bg-hover focus-visible:ring-2 focus-visible:ring-brand/40"

  if (event.task_id) {
    return (
      <Link className={className} href={`/tasks/${event.task_id}`}>
        {body}
      </Link>
    )
  }

  if (event.source === "calendar" || event.source === "google_calendar") {
    return (
      <button className={className} onClick={() => onOpenEvent(event)} type="button">
        {body}
      </button>
    )
  }

  return <div className={className}>{body}</div>
}

export function MobileCalendarAgenda({
  focusedDate,
  selectedDay,
  todayKey,
  eventsByDay,
  mode,
  loading,
  error,
  onModeChange,
  onSelectDay,
  onOpenEvent,
  showJournal,
  journalCount,
  journalDates,
  journalState,
}: {
  focusedDate: Date
  selectedDay: string
  todayKey: string
  eventsByDay: Map<string, CalendarEventItem[]>
  mode: MobileCalendarMode
  loading: boolean
  error: string | null
  onModeChange: (mode: MobileCalendarMode) => void
  onSelectDay: (date: Date) => void
  onOpenEvent: (event: CalendarEventItem) => void
  showJournal: boolean
  journalCount: number | null
  journalDates: string[]
  journalState: "idle" | "loading" | "ready" | "error"
}) {
  const selectedDate = dateFromKey(selectedDay)
  const events = eventsByDay.get(selectedDay) ?? []
  const heading = scheduleHeading(selectedDay, todayKey)
  const marked = new Set(journalDates)

  function shift(amount: number) {
    if (mode === "month") {
      onSelectDay(clampDayToMonth(selectedDate, addMonths(focusedDate, amount)))
      return
    }
    onSelectDay(addDays(selectedDate, amount * 7))
  }

  return (
    <div className="mt-5 pb-36">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1">
          <button
            aria-label={mode === "month" ? "前の月" : "前の週"}
            className="action-icon shrink-0"
            onClick={() => shift(-1)}
            type="button"
          >
            <ChevronLeft aria-hidden className="h-4 w-4" />
          </button>
          <h2 className="truncate text-base font-semibold text-text-primary">
            {MONTH_LABEL.format(mode === "month" ? focusedDate : selectedDate)}
          </h2>
          <button
            aria-label={mode === "month" ? "次の月" : "次の週"}
            className="action-icon shrink-0"
            onClick={() => shift(1)}
            type="button"
          >
            <ChevronRight aria-hidden className="h-4 w-4" />
          </button>
        </div>
        <button
          className="inline-flex h-11 shrink-0 items-center rounded-md border border-border-default px-3 text-sm font-semibold text-text-secondary outline-none transition-colors hover:bg-hover hover:text-text-primary focus-visible:ring-2 focus-visible:ring-brand/40"
          onClick={() => onModeChange(mode === "month" ? "week" : "month")}
          type="button"
        >
          {mode === "month" ? "週表示" : "月表示"}
        </button>
      </div>

      {mode === "month" ? (
        <div className="mt-4">
          <MonthCalendar
            eventsByDay={eventsByDay}
            focusedDate={focusedDate}
            onOpenEvent={onOpenEvent}
            onSelectDay={(date) => {
              onSelectDay(date)
              onModeChange("week")
            }}
            selectedDay={selectedDay}
            todayKey={todayKey}
          />
        </div>
      ) : (
        <>
          <div aria-label="週の日付" className="mt-4 grid grid-cols-7 gap-1" role="group">
            {weekDays(selectedDay).map((date) => {
              const key = dayKey(date)
              const selected = key === selectedDay
              const today = key === todayKey
              const hasMark = (eventsByDay.get(key)?.length ?? 0) > 0 || marked.has(key)
              return (
                <button
                  aria-current={today ? "date" : undefined}
                  aria-label={`${date.getMonth() + 1}月${date.getDate()}日${today ? "、今日" : ""}${selected ? "、選択中" : ""}${hasMark ? "、予定または記録あり" : ""}`}
                  aria-pressed={selected}
                  className={`flex min-h-11 flex-col items-center justify-center rounded-md px-0.5 py-1.5 outline-none focus-visible:ring-2 focus-visible:ring-brand/40 ${
                    selected ? "bg-brand text-brand-foreground" : "text-text-secondary hover:bg-hover"
                  }`}
                  key={key}
                  onClick={() => onSelectDay(date)}
                  type="button"
                >
                  <span className={`text-[10px] font-semibold ${selected ? "text-brand-foreground" : "text-text-muted"}`}>
                    {WEEKDAY_LABELS[date.getDay()]}
                  </span>
                  <span className="text-sm font-semibold leading-5">{date.getDate()}</span>
                  <span
                    aria-hidden
                    className={`mt-0.5 h-1 w-1 rounded-full ${hasMark ? (selected ? "bg-brand-foreground" : "bg-text-secondary") : "bg-transparent"}`}
                  />
                </button>
              )
            })}
          </div>

          <section aria-labelledby="mobile-schedule-heading" className="mt-6">
            <div className="flex items-baseline justify-between gap-3">
              <h2 className="text-base font-semibold text-text-primary" id="mobile-schedule-heading">
                {heading}
              </h2>
              <p className="text-xs font-semibold text-text-muted">
                {loading ? "" : error && events.length === 0 ? "" : `${events.length}件`}
              </p>
            </div>
            {loading ? (
              <LoadingRows label="予定を読み込んでいます" rows={2} className="mt-3" />
            ) : error && events.length === 0 ? (
              // The error banner above (with もう一度試す) already explains the failure.
              null
            ) : events.length === 0 ? (
              <p className="mt-3 text-sm leading-6 text-text-secondary">この日の予定はありません</p>
            ) : (
              <ul className="mt-3 space-y-2">
                {events.map((event) => (
                  <li key={event.id}>
                    <ScheduleRow day={selectedDate} event={event} onOpenEvent={onOpenEvent} />
                  </li>
                ))}
              </ul>
            )}
          </section>

          {showJournal ? (
            <p className="mt-3">
              <Link
                className="inline-flex min-h-11 items-center text-sm text-text-secondary outline-none hover:text-text-primary focus-visible:ring-2 focus-visible:ring-brand/40"
                href={`/journal?date=${selectedDay}`}
              >
                {journalDayLinkLabel(journalState === "ready" ? journalCount : null)}
              </Link>
            </p>
          ) : null}
        </>
      )}
    </div>
  )
}

function useMobileViewport() {
  const [matches, setMatches] = useState(false)
  useEffect(() => {
    const query = window.matchMedia("(max-width: 767px)")
    const update = () => setMatches(query.matches)
    update()
    query.addEventListener("change", update)
    return () => query.removeEventListener("change", update)
  }, [])
  return matches
}

export function MobileCalendarSection({
  request: send,
  focusedDate,
  selectedDay,
  todayKey,
  eventsByDay,
  loading,
  error,
  onSelectDay,
  onOpenEvent,
  showJournal,
}: {
  focusedDate: Date
  selectedDay: string
  todayKey: string
  eventsByDay: Map<string, CalendarEventItem[]>
  loading: boolean
  error: string | null
  onSelectDay: (date: Date) => void
  onOpenEvent: (event: CalendarEventItem) => void
  showJournal: boolean
  request: typeof apiFetch
}) {
  const isMobile = useMobileViewport()
  const [mode, setMode] = useState<MobileCalendarMode>("week")
  const from = dayKey(startOfWeek(dateFromKey(selectedDay)))
  const [snapshot, setSnapshot] = useState<{ from: string; counts: Record<string, number> | null } | null>(null)
  const journal = showJournal && isMobile && snapshot?.from === from ? snapshot : null

  useEffect(() => {
    if (!showJournal || !isMobile) return
    const to = dayKey(addDays(dateFromKey(from), 6))
    let request: AbortController | undefined
    const refresh = () => {
      request?.abort()
      request = new AbortController()
      const { signal } = request
      void fetchJournalEntryCounts({ from, to }, signal, send).then(counts => {
        if (!signal.aborted) setSnapshot({ from, counts })
      }).catch(() => {
        if (!signal.aborted) setSnapshot({ from, counts: null })
      })
    }
    refresh()
    window.addEventListener("renote-outbox-flushed", refresh)
    return () => {
      request?.abort()
      window.removeEventListener("renote-outbox-flushed", refresh)
    }
  }, [isMobile, from, showJournal, send])

  return (
    <MobileCalendarAgenda
      eventsByDay={eventsByDay}
      focusedDate={focusedDate}
      journalDates={Object.keys(journal?.counts ?? {})}
      journalCount={journal?.counts?.[selectedDay] ?? null}
      journalState={!journal ? "loading" : journal.counts ? "ready" : "error"}
      loading={loading}
      error={error}
      mode={mode}
      onModeChange={setMode}
      onOpenEvent={onOpenEvent}
      onSelectDay={onSelectDay}
      selectedDay={selectedDay}
      showJournal={showJournal}
      todayKey={todayKey}
    />
  )
}
