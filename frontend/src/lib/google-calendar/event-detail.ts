const DAY_FORMATTER = new Intl.DateTimeFormat("ja-JP", {
  month: "long",
  day: "numeric",
  weekday: "short",
  timeZone: "Asia/Tokyo",
})
const TIME_FORMATTER = new Intl.DateTimeFormat("ja-JP", {
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "Asia/Tokyo",
})
const DATE_KEY_FORMATTER = new Intl.DateTimeFormat("en-CA", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  timeZone: "Asia/Tokyo",
})
const CLOCK_PARTS_FORMATTER = new Intl.DateTimeFormat("en-US", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
  timeZone: "Asia/Tokyo",
})

function isMidnight(date: Date): boolean {
  const parts = CLOCK_PARTS_FORMATTER.formatToParts(date)
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((item) => item.type === type)?.value
  return part("hour") === "00" && part("minute") === "00" && part("second") === "00"
}

function previousDay(date: Date): Date {
  return new Date(date.getTime() - 86_400_000)
}

function sameDay(left: Date, right: Date): boolean {
  return DATE_KEY_FORMATTER.format(left) === DATE_KEY_FORMATTER.format(right)
}

export function googleCalendarEventDateLabel(startAt: string, endAt: string): string {
  const start = new Date(startAt)
  const end = new Date(endAt)
  const duration = end.getTime() - start.getTime()
  const allDay = isMidnight(start) && isMidnight(end) && duration >= 86_400_000
    && duration % 86_400_000 === 0

  if (allDay) {
    const inclusiveEnd = previousDay(end)
    return sameDay(start, inclusiveEnd)
      ? `${DAY_FORMATTER.format(start)} 終日`
      : `${DAY_FORMATTER.format(start)}〜${DAY_FORMATTER.format(inclusiveEnd)} 終日`
  }

  if (sameDay(start, end)) {
    return `${DAY_FORMATTER.format(start)} ${TIME_FORMATTER.format(start)} - ${TIME_FORMATTER.format(end)}`
  }

  return `${DAY_FORMATTER.format(start)} ${TIME_FORMATTER.format(start)} - ${DAY_FORMATTER.format(end)} ${TIME_FORMATTER.format(end)}`
}
