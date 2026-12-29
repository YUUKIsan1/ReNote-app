import { addDays, dayKey, startOfDay } from "../calendar/dates.ts"
import { serializeTaskScheduledAt } from "../tasks/scheduled-at.ts"

export type TimelineRange = "2w" | "1m" | "3m"
export type TimelineWindow = { start: Date; end: Date; days: Date[] }
type DatedTask = { id: string; project_id: string; status: string; scheduled_at: string | null }

export function mondayOf(date: Date): Date {
  const start = startOfDay(date)
  return addDays(start, -((start.getDay() + 6) % 7))
}
export function timelineWindow(anchor: Date, range: TimelineRange): TimelineWindow {
  const start = range === "2w" ? mondayOf(anchor) : new Date(anchor.getFullYear(), anchor.getMonth(), 1)
  const end = shiftTimeline(start, range, 1)
  const days: Date[] = []
  for (let date = start; date < end; date = addDays(date, 1)) days.push(date)
  return { start, end, days }
}
export function shiftTimeline(start: Date, range: TimelineRange, direction: number): Date {
  return range === "2w" ? addDays(mondayOf(start), direction * 14) : new Date(start.getFullYear(), start.getMonth() + direction * (range === "1m" ? 1 : 3), 1)
}
export function scheduledDay(task: Pick<DatedTask, "scheduled_at">): string | null {
  if (!task.scheduled_at) return null
  const date = new Date(task.scheduled_at)
  return Number.isFinite(date.getTime()) ? dayKey(date) : null
}
export function isOverdue(task: Pick<DatedTask, "status" | "scheduled_at">, today: Date): boolean {
  const key = scheduledDay(task)
  return task.status !== "approved" && key !== null && key < dayKey(today)
}
export function visibleTimelineTasks<T extends DatedTask>(tasks: T[], projectIds: string[], showCompleted: boolean): T[] {
  const ids = new Set(projectIds)
  return tasks.filter(task => ids.has(task.project_id) && (showCompleted || task.status !== "approved"))
}
export function projectSpan(tasks: Pick<DatedTask, "scheduled_at">[]): { start: string; end: string } | null {
  const days = tasks.map(scheduledDay).filter((key): key is string => key !== null).sort()
  return days.length ? { start: days[0], end: days[days.length - 1] } : null
}
// Cells are local days. A span may cross the window without any deadlines inside it.
export function mobileProjectTrack(tasks: DatedTask[], days: string[]) {
  const completedByDay = new Map<string, boolean>()
  for (const task of tasks) {
    const day = scheduledDay(task)
    if (day) completedByDay.set(day, completedByDay.get(day) !== false && task.status === "approved")
  }
  const dates = [...completedByDay.keys()].sort()
  const span = dates.length ? { start: dates[0], end: dates[dates.length - 1] } : null
  const markers = days.flatMap((day, index) => {
    const completed = completedByDay.get(day)
    return completed === undefined ? [] : [{ index, completed }]
  })
  // The end index is exclusive so a single deadline still fills one cell.
  const last = days.at(-1)
  const bar = span && last && span.end >= days[0] && span.start <= last ? {
    start: span.start < days[0] ? 0 : days.indexOf(span.start),
    end: span.end > last ? days.length : days.indexOf(span.end) + 1,
  } : null
  return { span, bar, markers }
}

export function concentrationCounts(tasks: Pick<DatedTask, "status" | "scheduled_at">[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const task of tasks) {
    const key = scheduledDay(task)
    if (key && task.status !== "approved") counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return new Map([...counts].filter(([, count]) => count >= 3))
}
export function mobileTimelineGroups<T extends DatedTask>(tasks: T[], window: TimelineWindow, today: Date): { label: string; tasks: T[] }[] {
  const dated = tasks.filter(task => scheduledDay(task) !== null).sort((a,b) => a.scheduled_at!.localeCompare(b.scheduled_at!))
  const overdue = dated.filter(task => isOverdue(task,today))
  const rest = dated.filter(task => !isOverdue(task,today))
  const startKey = dayKey(window.start), endKey = dayKey(window.end)
  const groups = [{ label: "期限切れ", tasks: overdue }, { label: "表示期間より前", tasks: rest.filter(task => scheduledDay(task)! < startKey) }]
  const thisWeek = mondayOf(today)
  for (let start = mondayOf(window.start); start < window.end; start = addDays(start,7)) {
    const weekKey = dayKey(start), nextKey = dayKey(addDays(start,7))
    const offset = Math.round((Date.UTC(start.getFullYear(),start.getMonth(),start.getDate()) - Date.UTC(thisWeek.getFullYear(),thisWeek.getMonth(),thisWeek.getDate())) / 604800000)
    const label = offset === 0 ? "今週" : offset === 1 ? "来週" : offset === 2 ? "再来週" : `${start.getMonth()+1}月${start.getDate()}日の週`
    groups.push({ label, tasks: rest.filter(task => { const key = scheduledDay(task)!; return key >= startKey && key < endKey && key >= weekKey && key < nextKey }) })
  }
  groups.push({ label: "それ以降", tasks: rest.filter(task => scheduledDay(task)! >= endKey) })
  return groups.filter(group => group.tasks.length > 0)
}
export function changeDeadlineDate(scheduledAt: string | null, key: string): string {
  if (!key) return ""
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) throw new Error("期限に有効な日付を入力してください")
  const previous = scheduledAt ? new Date(scheduledAt) : null
  const pad = (value: number, length = 2) => String(value).padStart(length,"0")
  const time = previous ? `${pad(previous.getHours())}:${pad(previous.getMinutes())}:${pad(previous.getSeconds())}.${pad(previous.getMilliseconds(),3)}` : "00:00:00.000"
  return serializeTaskScheduledAt(`${key}T${time}`)
}
export function shiftDeadline(scheduledAt: string | null, days: number, today: Date): string {
  const source = scheduledAt ? new Date(scheduledAt) : startOfDay(today)
  return changeDeadlineDate(scheduledAt, dayKey(addDays(source,days)))
}
