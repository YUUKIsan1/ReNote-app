import Link from "next/link"
import type { CSSProperties, ReactNode } from "react"
import { calendarLabelColorClasses } from "@/lib/calendar-label-colors"
import {
  DAY_HOUR_HEIGHT,
  WEEK_HOUR_HEIGHT,
  capColumnHeights,
  eventBlockLanePosition,
  eventBlockMetricsOnDay,
  eventClockLabelOnDay,
  eventContinuesFromPreviousDay,
  eventContinuesToNextDay,
  nowIndicatorTop,
  packTimelineColumns,
  timelineHeight,
  timelineHours,
  timelineWindowForEvents,
  visibleEventRangeOnDay,
  type TimelineWindow,
} from "@/lib/calendar/timeline"
import { WEEKDAY_LABELS, dayKey } from "@/lib/calendar/dates"
import type { CalendarEventItem } from "@/types/calendar"

function formatHour(hour: number) {
  return `${String(hour).padStart(2, "0")}:00`
}

function eventBlockClassName(event: CalendarEventItem) {
  if (event.source === "busy") {
    return "bg-sidebar-active text-text-secondary"
  }
  return calendarLabelColorClasses(event.color).soft
}

function EventHitTarget({
  event,
  className,
  style,
  onEdit,
  children,
}: {
  event: CalendarEventItem
  className: string
  style?: CSSProperties
  onEdit: (event: CalendarEventItem) => void
  children: ReactNode
}) {
  if (event.task_id) {
    return (
      <Link className={className} href={`/tasks/${event.task_id}`} style={style}>
        {children}
      </Link>
    )
  }

  if (event.source === "calendar" || event.source === "google_calendar") {
    return (
      <button className={className} onClick={() => onEdit(event)} style={style} type="button">
        {children}
      </button>
    )
  }

  return (
    <div className={className} style={style}>
      {children}
    </div>
  )
}

function eventBlockRadiusClass(continuesFromPrev: boolean, continuesToNext: boolean) {
  if (continuesFromPrev && continuesToNext) return "rounded-none"
  if (continuesFromPrev) return "rounded-r-md"
  if (continuesToNext) return "rounded-l-md"
  return "rounded-md"
}

function TimelineEventBlock({
  event,
  day,
  column,
  columns,
  top,
  height,
  compact = false,
  connectAcrossDays = false,
  onEdit,
}: {
  event: CalendarEventItem
  day: Date
  column: number
  columns: number
  top: number
  height: number
  compact?: boolean
  connectAcrossDays?: boolean
  onEdit: (event: CalendarEventItem) => void
}) {
  const startLabel = event.source === "holiday"
    ? "終日"
    : eventClockLabelOnDay(event.start_at, event.end_at, day)
  const continuesFromPrev =
    connectAcrossDays &&
    column === 0 &&
    eventContinuesFromPreviousDay(event.start_at, day)
  const continuesToNext =
    connectAcrossDays &&
    column === columns - 1 &&
    eventContinuesToNextDay(event.start_at, event.end_at, day)
  const className = `absolute z-[1] overflow-hidden ${eventBlockRadiusClass(continuesFromPrev, continuesToNext)} px-1.5 py-1 text-left outline-none transition-opacity hover:opacity-90 focus-visible:ring-2 focus-visible:ring-brand/40 ${eventBlockClassName(event)}`
  const style = {
    top,
    height,
    ...eventBlockLanePosition(column, columns, continuesFromPrev, continuesToNext),
  }

  return (
    <EventHitTarget className={className} event={event} onEdit={onEdit} style={style}>
      <span className={`block truncate font-semibold ${compact ? "text-[10px]" : "text-[11px]"}`}>
        {startLabel}
      </span>
      <span className={`block truncate ${compact ? "text-[10px]" : "text-xs"} font-semibold`}>
        {event.title}
      </span>
    </EventHitTarget>
  )
}

function HourLabels({
  hourHeight,
  timelineWindow,
}: {
  hourHeight: number
  timelineWindow: TimelineWindow
}) {
  return (
    <div className="relative border-r border-border-default" style={{ height: timelineHeight(hourHeight, timelineWindow) }}>
      {timelineHours(timelineWindow).map((hour, index) => (
        <p
          className="absolute right-1.5 text-[10px] font-semibold text-text-muted sm:right-2 sm:text-[11px]"
          key={hour}
          style={{ top: index * hourHeight + 2 }}
        >
          {formatHour(hour)}
        </p>
      ))}
    </div>
  )
}

function HourLines({
  hourHeight,
  timelineWindow,
}: {
  hourHeight: number
  timelineWindow: TimelineWindow
}) {
  return (
    <>
      {timelineHours(timelineWindow).map((hour, index) => (
        <div
          className="absolute inset-x-0 border-t border-border-default"
          key={hour}
          style={{ top: index * hourHeight }}
        />
      ))}
    </>
  )
}

function NowLine({
  hourHeight,
  today,
  timelineWindow,
}: {
  hourHeight: number
  today: boolean
  timelineWindow: TimelineWindow
}) {
  if (!today) return null
  const top = nowIndicatorTop(hourHeight, new Date(), timelineWindow)
  if (top == null) return null
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-x-0 z-10 flex items-center"
      style={{ top }}
    >
      <span className="h-2 w-2 shrink-0 -translate-x-1 rounded-full bg-brand" />
      <span className="h-px flex-1 bg-brand" />
    </div>
  )
}

function laneLayout(
  events: CalendarEventItem[],
  day: Date,
  hourHeight: number,
  timelineWindow: TimelineWindow,
) {
  const visible = events.flatMap((event) => {
    const range = visibleEventRangeOnDay(event.start_at, event.end_at, day, timelineWindow)
    const metrics = eventBlockMetricsOnDay(event.start_at, event.end_at, day, hourHeight, timelineWindow)
    return range && metrics
      ? [{ event, start: range.start, end: range.end, top: metrics.top, height: metrics.height }]
      : []
  })
  const packed = packTimelineColumns(
    visible.map((item) => ({ id: item.event.id, start: item.start, end: item.end })),
  )
  const byId = new Map(packed.map((item) => [item.id, item]))
  const laid = visible.map((item) => ({
    event: item.event,
    column: byId.get(item.event.id)?.column ?? 0,
    columns: byId.get(item.event.id)?.columns ?? 1,
    top: item.top,
    height: item.height,
  }))

  const capped = capColumnHeights(
    laid.map((item) => ({
      id: item.event.id,
      column: item.column,
      top: item.top,
      height: item.height,
    })),
    timelineHeight(hourHeight, timelineWindow),
  )
  const heightById = new Map(capped.map((item) => [item.id, item.height]))
  return laid.map((item) => ({
    ...item,
    height: heightById.get(item.event.id) ?? item.height,
  }))
}

export function DayTimeline({
  date,
  events,
  isToday,
  onEditEvent,
}: {
  date: Date
  events: CalendarEventItem[]
  isToday: boolean
  onEditEvent: (event: CalendarEventItem) => void
}) {
  const hourHeight = DAY_HOUR_HEIGHT
  const timelineWindow = timelineWindowForEvents(events, [date])
  const height = timelineHeight(hourHeight, timelineWindow)
  const laneEvents = laneLayout(events, date, hourHeight, timelineWindow)

  return (
    <div className="overflow-hidden rounded-xl border border-border-default bg-card">
      <div className="grid grid-cols-[48px_minmax(0,1fr)] sm:grid-cols-[56px_minmax(0,1fr)]">
        <HourLabels hourHeight={hourHeight} timelineWindow={timelineWindow} />
        <div className="relative bg-card" style={{ height }}>
          <HourLines hourHeight={hourHeight} timelineWindow={timelineWindow} />
          <NowLine hourHeight={hourHeight} today={isToday} timelineWindow={timelineWindow} />
          {laneEvents.map((item) => (
            <TimelineEventBlock
              column={item.column}
              columns={item.columns}
              day={date}
              event={item.event}
              height={item.height}
              key={item.event.id}
              onEdit={onEditEvent}
              top={item.top}
            />
          ))}
        </div>
      </div>
    </div>
  )
}

export function WeekTimeline({
  days,
  eventsByDay,
  selectedDay,
  todayKey,
  onClickDay,
  onEditEvent,
}: {
  days: Date[]
  eventsByDay: Map<string, CalendarEventItem[]>
  selectedDay: string
  todayKey: string
  onClickDay: (date: Date) => void
  onEditEvent: (event: CalendarEventItem) => void
}) {
  const hourHeight = WEEK_HOUR_HEIGHT
  const weekEvents = days.flatMap((date) => eventsByDay.get(dayKey(date)) ?? [])
  const timelineWindow = timelineWindowForEvents(weekEvents, days)
  const height = timelineHeight(hourHeight, timelineWindow)

  return (
    <div className="rounded-xl border border-border-default bg-card">
      <div className="overflow-x-auto rounded-xl">
        <div className="min-w-[720px]">
          <div className="grid grid-cols-[48px_repeat(7,minmax(0,1fr))] border-b border-border-default bg-primary sm:grid-cols-[56px_repeat(7,minmax(0,1fr))]">
            <div className="border-r border-border-default" />
            {days.map((date) => {
              const key = dayKey(date)
              const selected = selectedDay === key
              const today = key === todayKey

              return (
                <button
                  className={`flex min-h-14 flex-col items-center justify-center gap-1 border-r border-border-default px-1 py-2 text-center transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 ${
                    selected ? "bg-brand-muted/30" : ""
                  }`}
                  key={key}
                  onClick={() => onClickDay(date)}
                  type="button"
                >
                  <span className="text-[10px] font-semibold text-text-muted sm:text-xs">
                    {WEEKDAY_LABELS[date.getDay()]}
                  </span>
                  <span
                    className={`grid h-7 w-7 place-items-center rounded-full text-sm font-semibold ${
                      today
                        ? "bg-brand text-brand-foreground"
                        : selected
                          ? "text-text-primary"
                          : "text-text-secondary"
                    }`}
                  >
                    {date.getDate()}
                  </span>
                </button>
              )
            })}
          </div>
          <div className="grid grid-cols-[48px_repeat(7,minmax(0,1fr))] sm:grid-cols-[56px_repeat(7,minmax(0,1fr))]">
            <HourLabels hourHeight={hourHeight} timelineWindow={timelineWindow} />
            {days.map((date) => {
              const key = dayKey(date)
              const selected = selectedDay === key
              const events = eventsByDay.get(key) ?? []

              return (
                <div
                  className={`relative overflow-visible border-r border-border-default ${
                    selected ? "bg-brand-muted/10" : "bg-card"
                  }`}
                  key={key}
                  style={{ height }}
                >
                  <HourLines hourHeight={hourHeight} timelineWindow={timelineWindow} />
                  <NowLine hourHeight={hourHeight} today={key === todayKey} timelineWindow={timelineWindow} />
                  {laneLayout(events, date, hourHeight, timelineWindow).map((item) => (
                    <TimelineEventBlock
                      column={item.column}
                      columns={item.columns}
                      compact
                      connectAcrossDays
                      day={date}
                      event={item.event}
                      height={item.height}
                      key={item.event.id}
                      onEdit={onEditEvent}
                      top={item.top}
                    />
                  ))}
                </div>
              )
            })}
          </div>
        </div>
      </div>
    </div>
  )
}
