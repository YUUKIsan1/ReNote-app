export const TIMELINE_START_HOUR = 8
export const TIMELINE_HOUR_COUNT = 13
export const DAY_HOUR_HEIGHT = 64
export const WEEK_HOUR_HEIGHT = 52

export type TimelineWindow = {
  startHour: number
  hourCount: number
}

export const DEFAULT_TIMELINE_WINDOW: TimelineWindow = {
  startHour: TIMELINE_START_HOUR,
  hourCount: TIMELINE_HOUR_COUNT,
}

export function timelineHours(window: TimelineWindow = DEFAULT_TIMELINE_WINDOW) {
  return Array.from({ length: window.hourCount }, (_, index) => window.startHour + index)
}

export function timelineHeight(
  hourHeight: number,
  window: TimelineWindow = DEFAULT_TIMELINE_WINDOW,
) {
  return window.hourCount * hourHeight
}

export function minutesFromMidnight(date: Date) {
  return date.getHours() * 60 + date.getMinutes()
}

function effectiveEndTime(startAt: string, endAt: string) {
  const start = new Date(startAt).getTime()
  const end = new Date(endAt).getTime()
  return end > start ? end : start + 15 * 60_000
}

function dayBounds(day: Date) {
  const dayStart = new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime()
  const dayEnd = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1).getTime()
  return { dayStart, dayEnd }
}

function timelineRange(day: Date, window: TimelineWindow = DEFAULT_TIMELINE_WINDOW) {
  const rangeStart = new Date(
    day.getFullYear(),
    day.getMonth(),
    day.getDate(),
    window.startHour,
    0,
    0,
    0,
  ).getTime()
  const rangeEnd = rangeStart + window.hourCount * 60 * 60_000
  return { rangeStart, rangeEnd }
}

function formatClock(ms: number, dayEnd?: number) {
  if (dayEnd != null && ms >= dayEnd) return "24:00"
  const date = new Date(ms)
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`
}

export function timelineWindowForEvents(
  items: { start_at: string; end_at: string }[],
  days: Date[],
): TimelineWindow {
  let startHour = TIMELINE_START_HOUR
  let endHour = TIMELINE_START_HOUR + TIMELINE_HOUR_COUNT

  for (const day of days) {
    const { dayStart, dayEnd } = dayBounds(day)
    for (const item of items) {
      const start = Math.max(new Date(item.start_at).getTime(), dayStart)
      const end = Math.min(effectiveEndTime(item.start_at, item.end_at), dayEnd)
      if (end <= start) continue
      startHour = Math.min(startHour, Math.floor((start - dayStart) / 3_600_000))
      endHour = Math.max(endHour, Math.ceil((end - dayStart) / 3_600_000))
    }
  }

  startHour = Math.max(0, startHour)
  endHour = Math.min(24, Math.max(endHour, startHour + 1))
  return { startHour, hourCount: endHour - startHour }
}

export function visibleEventRangeOnDay(
  startAt: string,
  endAt: string,
  day: Date,
  window: TimelineWindow = DEFAULT_TIMELINE_WINDOW,
) {
  const start = new Date(startAt).getTime()
  const end = effectiveEndTime(startAt, endAt)
  const { rangeStart, rangeEnd } = timelineRange(day, window)
  const visStart = Math.max(start, rangeStart)
  const visEnd = Math.min(end, rangeEnd)
  if (visEnd <= visStart) return null
  return { start: visStart, end: visEnd, rangeStart, rangeEnd }
}

export function isEventBeforeTimeline(startAt: string, endAt: string, day: Date) {
  const end = effectiveEndTime(startAt, endAt)
  const { rangeStart } = timelineRange(day)
  const { dayStart } = dayBounds(day)
  return end > dayStart && end <= rangeStart
}

export function isEventAfterTimeline(startAt: string, endAt: string, day: Date) {
  const start = new Date(startAt).getTime()
  const end = effectiveEndTime(startAt, endAt)
  const { rangeEnd } = timelineRange(day)
  const { dayEnd } = dayBounds(day)
  return start < dayEnd && start >= rangeEnd && end > rangeEnd
}

export function eventContinuesFromPreviousDay(startAt: string, day: Date) {
  const { dayStart } = dayBounds(day)
  return new Date(startAt).getTime() < dayStart
}

export function eventContinuesToNextDay(startAt: string, endAt: string, day: Date) {
  const { dayEnd } = dayBounds(day)
  return effectiveEndTime(startAt, endAt) > dayEnd
}

export function eventBlockLanePosition(
  column: number,
  columns: number,
  continuesFromPrev = false,
  continuesToNext = false,
) {
  const slot = 100 / columns
  const padLeft = continuesFromPrev ? 0 : 4
  const padRight = continuesToNext ? 0 : 4
  const extraLeft = continuesFromPrev ? 1 : 0
  const inset = padLeft + padRight - extraLeft
  return {
    left: `calc(${column * slot}% + ${padLeft - extraLeft}px)`,
    width: inset >= 0 ? `calc(${slot}% - ${inset}px)` : `calc(${slot}% + ${-inset}px)`,
  }
}

export function eventClockLabelOnDay(startAt: string, endAt: string, day: Date) {
  const start = new Date(startAt).getTime()
  const end = effectiveEndTime(startAt, endAt)
  const { dayStart, dayEnd } = dayBounds(day)
  if (start >= dayStart && start < dayEnd) return formatClock(start)

  const visStart = Math.max(start, dayStart)
  const visEnd = Math.min(end, dayEnd)
  if (visEnd <= visStart) return formatClock(start)
  return `${formatClock(visStart)}–${formatClock(visEnd, dayEnd)}`
}

export function eventBlockMetricsOnDay(
  startAt: string,
  endAt: string,
  day: Date,
  hourHeight: number,
  window: TimelineWindow = DEFAULT_TIMELINE_WINDOW,
) {
  const visible = visibleEventRangeOnDay(startAt, endAt, day, window)
  if (!visible) return null
  const pxPerMs = hourHeight / (60 * 60_000)
  const rawHeight = (visible.end - visible.start) * pxPerMs
  const remaining = (visible.rangeEnd - visible.start) * pxPerMs
  return {
    top: (visible.start - visible.rangeStart) * pxPerMs,
    height: Math.min(Math.max(rawHeight, 22), Math.max(remaining, 1)),
  }
}

export function eventBlockMetrics(startAt: string, endAt: string, hourHeight: number) {
  return eventBlockMetricsOnDay(startAt, endAt, new Date(startAt), hourHeight)
}

export function nowIndicatorTop(
  hourHeight: number,
  now = new Date(),
  window: TimelineWindow = DEFAULT_TIMELINE_WINDOW,
) {
  const minutes = minutesFromMidnight(now)
  const rangeStart = window.startHour * 60
  const rangeEnd = (window.startHour + window.hourCount) * 60
  if (minutes < rangeStart || minutes > rangeEnd) return null
  return (minutes - rangeStart) * (hourHeight / 60)
}

export function packTimelineColumns(
  items: { id: string; start: number; end: number }[],
): { id: string; column: number; columns: number }[] {
  const sorted = [...items].sort((a, b) => a.start - b.start || a.end - b.end)
  const columnEnd: number[] = []
  const assigned: { id: string; column: number; start: number; end: number }[] = []

  for (const item of sorted) {
    let column = columnEnd.findIndex((end) => end <= item.start)
    if (column === -1) {
      column = columnEnd.length
      columnEnd.push(item.end)
    } else {
      columnEnd[column] = item.end
    }
    assigned.push({ id: item.id, column, start: item.start, end: item.end })
  }

  const parent = assigned.map((_, index) => index)
  function find(index: number): number {
    if (parent[index] !== index) parent[index] = find(parent[index])
    return parent[index]
  }
  function union(left: number, right: number) {
    const leftRoot = find(left)
    const rightRoot = find(right)
    if (leftRoot !== rightRoot) parent[leftRoot] = rightRoot
  }

  for (let i = 0; i < assigned.length; i += 1) {
    for (let j = i + 1; j < assigned.length; j += 1) {
      if (assigned[i].start < assigned[j].end && assigned[j].start < assigned[i].end) {
        union(i, j)
      }
    }
  }

  const clusterColumns = new Map<number, number>()
  assigned.forEach((item, index) => {
    const root = find(index)
    clusterColumns.set(root, Math.max(clusterColumns.get(root) ?? 0, item.column + 1))
  })

  return assigned.map((item, index) => ({
    id: item.id,
    column: item.column,
    columns: clusterColumns.get(find(index)) ?? item.column + 1,
  }))
}

export function capColumnHeights(
  items: { id: string; column: number; top: number; height: number }[],
  laneBottom: number,
) {
  const next = items.map((item) => ({ ...item }))
  const groups = new Map<number, typeof next>()

  for (const item of next) {
    const group = groups.get(item.column) ?? []
    group.push(item)
    groups.set(item.column, group)
  }

  for (const group of groups.values()) {
    group.sort((a, b) => a.top - b.top || a.height - b.height)
    for (let index = 0; index < group.length; index += 1) {
      const item = group[index]
      const limit = (group[index + 1]?.top ?? laneBottom) - item.top - 1
      item.height = Math.min(item.height, Math.max(limit, 2))
    }
  }

  return next
}
