export const EVENT_DURATION_OPTIONS = [15, 30, 45, 60, 90] as const
export const DEFAULT_EVENT_START_TIME = "09:00"
export const DEFAULT_EVENT_DURATION_MINUTES = 30

export function eventStartAt(date: string, time: string) {
  return new Date(`${date}T${time}:00`)
}

export function eventEndAt(start: Date, durationMinutes: number) {
  return new Date(start.getTime() + durationMinutes * 60_000)
}

export function canCreateEvent(input: {
  title: string
  labelId: string | null
  date: string
  startTime: string
}) {
  if (!input.title.trim() || !input.labelId) return false
  const start = eventStartAt(input.date, input.startTime)
  return !Number.isNaN(start.getTime())
}

export function canCreateMeet(input: {
  labelId: string | null
  candidates: string[]
  startTime: string
  participantIds: string[]
}) {
  if (!input.labelId || input.candidates.length === 0 || input.participantIds.length === 0) {
    return false
  }
  const firstDate = [...input.candidates].sort()[0]
  const start = eventStartAt(firstDate, input.startTime)
  return !Number.isNaN(start.getTime())
}

export function calendarFetchRange(date: string) {
  const center = eventStartAt(date, "00:00")
  const start = new Date(center)
  start.setMonth(start.getMonth() - 1)
  const end = new Date(center)
  end.setMonth(end.getMonth() + 2)
  return { start_at: start.toISOString(), end_at: end.toISOString() }
}

export function formatClockTime(date: Date) {
  const pad = (value: number) => String(value).padStart(2, "0")
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`
}

const EVENT_DAY_FORMATTER = new Intl.DateTimeFormat("ja-JP", {
  month: "long",
  day: "numeric",
  weekday: "short",
})

export function eventRangeLabel(date: string, startTime: string, durationMinutes: number) {
  const start = eventStartAt(date, startTime)
  const end = eventEndAt(start, durationMinutes)
  return `${EVENT_DAY_FORMATTER.format(start)} ${formatClockTime(start)}–${formatClockTime(end)}`
}
