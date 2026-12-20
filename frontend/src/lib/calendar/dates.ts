export const WEEKDAY_LABELS = ["日", "月", "火", "水", "木", "金", "土"] as const

const DAY_KEY_FORMATTER = new Intl.DateTimeFormat("en-CA", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
})

export function startOfDay(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate())
}

export function startOfMonth(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), 1)
}

export function addDays(date: Date, amount: number) {
  const next = new Date(date)
  next.setDate(next.getDate() + amount)
  return next
}

export function addMonths(date: Date, amount: number) {
  return new Date(date.getFullYear(), date.getMonth() + amount, 1)
}

export function dayKey(date: Date) {
  return DAY_KEY_FORMATTER.format(date)
}

export function normalizeEventDate(value?: string) {
  if (value && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value
  return dayKey(new Date())
}

export function dateFromKey(key: string) {
  return new Date(`${key}T00:00:00`)
}

export function sameMonth(date: Date, month: Date) {
  return date.getFullYear() === month.getFullYear() && date.getMonth() === month.getMonth()
}

export function monthDays(month: Date) {
  const first = startOfMonth(month)
  const days: Date[] = []
  const cursor = new Date(first)
  cursor.setDate(cursor.getDate() - cursor.getDay())

  while (days.length < 42) {
    days.push(new Date(cursor))
    cursor.setDate(cursor.getDate() + 1)
  }

  return days
}

export function weekRangeLabel(start: Date, end: Date) {
  if (start.getFullYear() === end.getFullYear() && start.getMonth() === end.getMonth()) {
    return `${start.getMonth() + 1}月${start.getDate()}日〜${end.getDate()}日`
  }

  return `${start.getMonth() + 1}月${start.getDate()}日〜${end.getMonth() + 1}月${end.getDate()}日`
}

export function clampDayToMonth(sourceDay: Date, month: Date) {
  const last = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate()
  return new Date(month.getFullYear(), month.getMonth(), Math.min(sourceDay.getDate(), last))
}

function effectiveEndTime(startAt: string, endAt: string) {
  const start = new Date(startAt).getTime()
  const end = new Date(endAt).getTime()
  return end > start ? end : start + 15 * 60_000
}

export function overlappingDayKeys(startAt: string, endAt: string) {
  const start = startOfDay(new Date(startAt))
  const endTime = effectiveEndTime(startAt, endAt)
  const keys: string[] = []
  let cursor = start

  while (cursor.getTime() < endTime && keys.length < 31) {
    keys.push(dayKey(cursor))
    cursor = addDays(cursor, 1)
  }

  return keys.length > 0 ? keys : [dayKey(start)]
}
