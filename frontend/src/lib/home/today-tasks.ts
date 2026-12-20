import type { TodaySource } from "@/lib/home/views"
import type { Task } from "@/types/task"

const INCOMPLETE_STATUSES = new Set<Task["status"]>([
  "pending",
  "in_progress",
  "waiting_approval",
  "revising",
  "failed",
])

const WEEKDAY_LABELS = ["日", "月", "火", "水", "木", "金", "土"]

function startOfLocalDay(now = new Date()): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate())
}

function startOfLocalWeek(now = new Date()): Date {
  const start = startOfLocalDay(now)
  const weekday = start.getDay()
  const mondayOffset = weekday === 0 ? -6 : 1 - weekday
  start.setDate(start.getDate() + mondayOffset)
  return start
}

export function isIncompleteTask(task: Task): boolean {
  return INCOMPLETE_STATUSES.has(task.status)
}

export function isSameLocalDay(value: string | null, now = new Date()): boolean {
  if (!value) return false
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return false
  const start = startOfLocalDay(now)
  const next = new Date(start)
  next.setDate(next.getDate() + 1)
  return date >= start && date < next
}

export function isBeforeLocalDay(value: string | null, now = new Date()): boolean {
  if (!value) return false
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return false
  return date < startOfLocalDay(now)
}

export function isInLocalWeek(value: string | null, now = new Date()): boolean {
  if (!value) return false
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return false
  const start = startOfLocalWeek(now)
  const end = new Date(start)
  end.setDate(end.getDate() + 7)
  return date >= start && date < end
}

export function weekdayLabel(value: string | null, now = new Date()): string | null {
  if (!value) return null
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  if (isSameLocalDay(value, now)) return "今日"
  return WEEKDAY_LABELS[date.getDay()] ?? null
}

export function completedWeekdayLabel(value: string | null, now = new Date()): string | null {
  if (!value) return null
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  if (isSameLocalDay(value, now)) return "今日"
  if (isInLocalWeek(value, now)) return WEEKDAY_LABELS[date.getDay()] ?? null
  return `${date.getMonth() + 1}/${date.getDate()}`
}

export function rankTodayTasks(
  tasks: Task[],
  sources: TodaySource[],
  chosenTaskIds: string[] = [],
  now = new Date(),
): Task[] {
  const chosen = new Set(chosenTaskIds)

  const ranked = tasks
    .filter((task) => isIncompleteTask(task))
    .map((task) => {
      const scheduledToday = isSameLocalDay(task.scheduled_at, now)
      const chosenToday = chosen.has(task.id)
      const overdue = isBeforeLocalDay(task.scheduled_at, now)
      const inProgress = task.status === "in_progress"
      let rank = 99

      if (sources.includes("scheduled_today") && scheduledToday) rank = Math.min(rank, 0)
      if (sources.includes("chosen_today") && chosenToday) rank = Math.min(rank, 1)
      if (sources.includes("overdue") && overdue) rank = Math.min(rank, 2)
      if (sources.includes("in_progress") && inProgress) rank = Math.min(rank, 3)

      return { task, rank, touch: new Date(task.created_at).getTime() }
    })
    .filter((item) => item.rank < 99)
    .sort((left, right) => left.rank - right.rank || right.touch - left.touch)

  return ranked.map((item) => item.task)
}

export const WEEK_TASK_LIMIT = 7
export const PROJECT_TASK_LIMIT = 5

export function rankWeekTasks(tasks: Task[], now = new Date()): Task[] {
  return tasks
    .filter((task) => isIncompleteTask(task) && isInLocalWeek(task.scheduled_at, now))
    .sort((left, right) => {
      const leftTime = new Date(left.scheduled_at ?? left.created_at).getTime()
      const rightTime = new Date(right.scheduled_at ?? right.created_at).getTime()
      return leftTime - rightTime
    })
}

export function todayTaskHints(task: Task, now = new Date()): string[] {
  const hints: string[] = []

  if (isSameLocalDay(task.scheduled_at, now)) hints.push("今日")
  else if (isBeforeLocalDay(task.scheduled_at, now)) hints.push("期限超過")

  if (task.time_budget_minutes > 0) hints.push(`目安${task.time_budget_minutes}分`)
  if (task.status === "in_progress") hints.push("進行中")

  return hints
}

export function weekTaskHints(task: Task, now = new Date()): string[] {
  const hints: string[] = []
  const weekday = weekdayLabel(task.scheduled_at, now)
  if (weekday) hints.push(weekday)
  if (task.project_name) hints.push(task.project_name)
  if (task.time_budget_minutes > 0) hints.push(`目安${task.time_budget_minutes}分`)
  return hints
}

const NEXT_ACTION_SOURCES = ["scheduled_today", "overdue", "in_progress"] as const

export function splitNextActions(tasks: Task[], now = new Date()) {
  const incomplete = tasks.filter(isIncompleteTask)
  const today = rankTodayTasks(incomplete, [...NEXT_ACTION_SOURCES], [], now)
  const todayIds = new Set(today.map((task) => task.id))
  const next = incomplete.filter((task) => !todayIds.has(task.id))
  const done = tasks
    .filter((task) => task.status === "approved" && task.approved_at)
    .sort((left, right) => {
      const leftTime = new Date(left.approved_at ?? left.created_at).getTime()
      const rightTime = new Date(right.approved_at ?? right.created_at).getTime()
      return rightTime - leftTime
    })

  return { today, next, done }
}

export function nextTaskForProject(tasks: Task[], projectId: string, now = new Date()): Task | null {
  const { today, next } = splitNextActions(
    tasks.filter((task) => task.project_id === projectId),
    now,
  )
  return today[0] ?? next[0] ?? null
}
