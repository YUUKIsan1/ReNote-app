import type { CalendarEventItem } from "@/types/calendar"

// node:test で実行されるため ../calendar/dates を実行時 import せず、
// 必要な日付ヘルパだけをローカルに持つ（実装は lib/calendar/dates.ts と同じ）。
const DAY_KEY_FORMATTER = new Intl.DateTimeFormat("en-CA", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
})

function dayKey(date: Date) {
  return DAY_KEY_FORMATTER.format(date)
}

function dateFromKey(key: string) {
  return new Date(`${key}T00:00:00`)
}

function startOfDay(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate())
}

function addDays(date: Date, amount: number) {
  const next = new Date(date)
  next.setDate(next.getDate() + amount)
  return next
}

export type JapaneseHoliday = { key: string; name: string }

function nthWeekdayOfMonth(year: number, month: number, weekday: number, nth: number) {
  const first = new Date(year, month - 1, 1)
  const offset = (weekday - first.getDay() + 7) % 7
  return 1 + offset + (nth - 1) * 7
}

// 1980–2099 で有効な春分・秋分の近似式
function vernalEquinoxDay(year: number) {
  return Math.floor(20.8431 + 0.242194 * (year - 1980)) - Math.floor((year - 1980) / 4)
}

function autumnalEquinoxDay(year: number) {
  return Math.floor(23.2488 + 0.242194 * (year - 1980)) - Math.floor((year - 1980) / 4)
}

function pad(value: number) {
  return String(value).padStart(2, "0")
}

/** 現行制度（2020年〜）のルールを全年に適用する。過去の制度差は扱わない。 */
export function japaneseHolidays(year: number): JapaneseHoliday[] {
  const names = new Map<string, string>()
  const set = (month: number, day: number, name: string) => {
    names.set(`${year}-${pad(month)}-${pad(day)}`, name)
  }

  set(1, 1, "元日")
  set(1, nthWeekdayOfMonth(year, 1, 1, 2), "成人の日")
  set(2, 11, "建国記念の日")
  set(2, 23, "天皇誕生日")
  set(3, vernalEquinoxDay(year), "春分の日")
  set(4, 29, "昭和の日")
  set(5, 3, "憲法記念日")
  set(5, 4, "みどりの日")
  set(5, 5, "こどもの日")
  set(7, nthWeekdayOfMonth(year, 7, 1, 3), "海の日")
  set(8, 11, "山の日")
  set(9, nthWeekdayOfMonth(year, 9, 1, 3), "敬老の日")
  set(9, autumnalEquinoxDay(year), "秋分の日")
  set(10, nthWeekdayOfMonth(year, 10, 1, 2), "スポーツの日")
  set(11, 3, "文化の日")
  set(11, 23, "勤労感謝の日")

  // 国民の休日: 前後を祝日に挟まれた平日（日曜を除く）
  for (const key of [...names.keys()]) {
    const next = addDays(dateFromKey(key), 2)
    if (!names.has(dayKey(next))) continue
    const middle = addDays(dateFromKey(key), 1)
    const middleKey = dayKey(middle)
    if (names.has(middleKey) || middle.getDay() === 0) continue
    names.set(middleKey, "国民の休日")
  }

  // 振替休日: 日曜の祝日の直後にある祝日でない日を休日にする
  for (const key of [...names.keys()]) {
    if (dateFromKey(key).getDay() !== 0) continue
    let cursor = addDays(dateFromKey(key), 1)
    while (names.has(dayKey(cursor))) cursor = addDays(cursor, 1)
    names.set(dayKey(cursor), "振替休日")
  }

  return [...names.entries()].sort().map(([key, name]) => ({ key, name }))
}

export function japaneseHolidayItems(startAt: string, endAt: string): CalendarEventItem[] {
  const start = startOfDay(new Date(startAt))
  const end = new Date(endAt)
  const items: CalendarEventItem[] = []

  for (let year = start.getFullYear(); year <= end.getFullYear(); year += 1) {
    for (const holiday of japaneseHolidays(year)) {
      const day = dateFromKey(holiday.key)
      if (day.getTime() < start.getTime() || day.getTime() >= end.getTime()) continue
      items.push({
        id: `holiday:${holiday.key}`,
        source: "holiday",
        title: holiday.name,
        description: "",
        start_at: day.toISOString(),
        end_at: addDays(day, 1).toISOString(),
        calendar_list_id: null,
        calendar_list_name: "祝日",
        color: "rose",
        owner: { id: "holiday", initials: "祝", display_name: "祝日" },
        participants: [],
        participant_response_status: null,
        can_edit: false,
        busy_only: false,
      })
    }
  }

  return items
}

export function withoutHolidayItems(events: CalendarEventItem[]): CalendarEventItem[] {
  return events.filter((event) => event.source !== "holiday")
}

export function mergeHolidayItems(
  events: CalendarEventItem[],
  holidayItems: CalendarEventItem[],
): CalendarEventItem[] {
  return [...withoutHolidayItems(events), ...holidayItems]
}
