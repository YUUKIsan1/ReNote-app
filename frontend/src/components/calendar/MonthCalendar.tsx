"use client"

import Link from "next/link"
import { useState } from "react"
import { Clock } from "lucide-react"
import { calendarLabelColorClasses } from "@/lib/calendar-label-colors"
import { WEEKDAY_LABELS, dateFromKey, dayKey, monthDays, sameMonth } from "@/lib/calendar/dates"
import { eventClockLabelOnDay } from "@/lib/calendar/timeline"
import type { CalendarEventItem } from "@/types/calendar"

const DAY_HEADING_FORMATTER = new Intl.DateTimeFormat("ja-JP", {
  month: "long",
  day: "numeric",
  weekday: "short",
})

function EventRow({
  event,
  day,
  onOpenEvent,
}: {
  event: CalendarEventItem
  day: Date
  onOpenEvent: (event: CalendarEventItem) => void
}) {
  const body = (
    <>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2 text-xs text-text-muted">
          <Clock aria-hidden className="h-3.5 w-3.5" />
          {eventClockLabelOnDay(event.start_at, event.end_at, day)}
          {event.source === "calendar" && !event.can_edit
            ? " · 共有"
            : event.calendar_list_name
              ? ` · ${event.calendar_list_name}`
              : ""}
        </span>
        <span className="mt-1 block truncate text-sm font-semibold text-text-primary">
          {event.title}
        </span>
      </span>
    </>
  )

  const className =
    "flex min-h-16 w-full items-center gap-3 rounded-xl border border-border-default bg-card px-3 py-3 text-left outline-none transition-colors hover:bg-hover focus-visible:ring-2 focus-visible:ring-brand/40"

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

export function MonthCalendar({
  focusedDate,
  selectedDay,
  todayKey,
  eventsByDay,
  onSelectDay,
  onOpenEvent,
}: {
  focusedDate: Date
  selectedDay: string
  todayKey: string
  eventsByDay: Map<string, CalendarEventItem[]>
  onSelectDay: (date: Date) => void
  onOpenEvent: (event: CalendarEventItem) => void
}) {
  const selectedEvents = eventsByDay.get(selectedDay) ?? []
  const [expandedDay, setExpandedDay] = useState<string | null>(null)
  const expanded = expandedDay === selectedDay
  const visibleEvents = expanded ? selectedEvents : selectedEvents.slice(0, 2)

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start">
      <section className="overflow-hidden rounded-xl border border-border-default bg-card">
        <div className="grid grid-cols-7 border-b border-border-default">
          {WEEKDAY_LABELS.map((label) => (
            <p
              className="py-2 text-center text-[11px] font-semibold text-text-muted"
              key={label}
            >
              {label}
            </p>
          ))}
        </div>
        <div className="grid grid-cols-7">
          {monthDays(focusedDate).map((date) => {
            const key = dayKey(date)
            const events = eventsByDay.get(key) ?? []
            const inMonth = sameMonth(date, focusedDate)
            const selected = key === selectedDay
            const today = key === todayKey

            return (
              <button
                aria-current={today ? "date" : undefined}
                aria-label={
                  events.length > 0
                    ? `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日、予定${events.length}件`
                    : `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`
                }
                aria-pressed={selected}
                className={`flex min-h-[4.5rem] flex-col items-center gap-1 border-b border-r border-border-default px-1 py-2 text-center outline-none transition-colors hover:bg-hover focus-visible:ring-2 focus-visible:ring-brand/40 sm:min-h-20 [&:nth-child(7n)]:border-r-0 ${
                  selected ? "bg-brand-muted/30" : "bg-card"
                }`}
                key={key}
                onClick={() => onSelectDay(date)}
                type="button"
              >
                <span
                  className={`grid h-7 w-7 place-items-center rounded-full text-sm font-semibold ${
                    today
                      ? "bg-brand text-brand-foreground"
                      : selected
                        ? "text-text-primary"
                        : inMonth
                          ? "text-text-secondary"
                          : "text-text-muted/50"
                  }`}
                >
                  {date.getDate()}
                </span>
                <span className="flex min-h-3 items-center justify-center gap-0.5">
                  {events.slice(0, 3).map((event) => (
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${calendarLabelColorClasses(event.color).dot}`}
                      key={event.id}
                    />
                  ))}
                  {events.length > 3 ? (
                    <span className="text-[9px] font-semibold leading-none text-text-muted">
                      +{events.length - 3}
                    </span>
                  ) : null}
                </span>
              </button>
            )
          })}
        </div>
      </section>

      <section>
        <h2 className="text-lg font-semibold text-text-primary">
          {DAY_HEADING_FORMATTER.format(dateFromKey(selectedDay))}
        </h2>

        {selectedEvents.length === 0 ? (
          <div className="mt-4">
            <p className="text-sm font-semibold text-text-primary">予定はありません</p>
            <p className="mt-1 text-sm leading-6 text-text-secondary">余白のある一日です。</p>
          </div>
        ) : (
          <>
            <ul className="mt-4 space-y-2">
              {visibleEvents.map((event) => (
                <li key={event.id}>
                  <EventRow
                    day={dateFromKey(selectedDay)}
                    event={event}
                    onOpenEvent={onOpenEvent}
                  />
                </li>
              ))}
            </ul>
            {selectedEvents.length > 2 ? (
              <button
                aria-expanded={expanded}
                className="mt-3 text-sm font-semibold text-brand transition-colors hover:text-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
                onClick={() => setExpandedDay(expanded ? null : selectedDay)}
                type="button"
              >
                {expanded ? "一部だけ見る" : `${selectedEvents.length}件すべて見る`}
              </button>
            ) : null}
          </>
        )}
      </section>
    </div>
  )
}
