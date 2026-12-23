import { addDays, dateFromKey, dayKey, startOfDay } from "./dates.ts"
import type { CalendarEventItem } from "../../types/calendar.ts"

const DAY_LABEL = new Intl.DateTimeFormat("ja-JP", { month: "long", day: "numeric" })

export type CalendarEventKind = "予定" | "Google カレンダー" | "タスクの期限" | "祝日"

export function startOfWeek(date: Date) {
  const start = startOfDay(date)
  start.setDate(start.getDate() - start.getDay())
  return start
}

export function weekDays(selectedDay: string) {
  const start = startOfWeek(dateFromKey(selectedDay))
  return Array.from({ length: 7 }, (_, index) => addDays(start, index))
}

export function calendarEventKind(event: CalendarEventItem): CalendarEventKind {
  if (event.source === "holiday") return "祝日"
  if (event.source === "google_calendar") return "Google カレンダー"
  if (event.source === "task") return "タスクの期限"
  return "予定"
}

export function scheduleHeading(selectedDay: string, todayKey: string) {
  if (selectedDay === todayKey) return "今日の予定"
  return `${DAY_LABEL.format(dateFromKey(selectedDay))}の予定`
}

export function journalDayLinkLabel(count: number | null) {
  if (count && count > 0) return `この日のジャーナルを見る · ${count}件 →`
  return "この日のジャーナルを見る →"
}

export function weekDateKeys(selectedDay: string) {
  return weekDays(selectedDay).map((date) => dayKey(date))
}
