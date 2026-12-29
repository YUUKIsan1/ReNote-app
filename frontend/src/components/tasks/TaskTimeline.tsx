import Link from "next/link"
import { useEffect, useMemo, useState } from "react"
import { TimelineAxis, TimelineControls, axisTicks, useTimelinePeriod } from "@/components/common/TimelineControls"
import { TaskStatusBadge } from "@/components/tasks/TaskStatusBadge"
import { addDays, dateFromKey, dayKey, startOfDay, WEEKDAY_LABELS } from "@/lib/calendar/dates"
import { scheduledDay } from "@/lib/projects/timeline"
import type { Task } from "@/types/task"

type Props = {
  tasks: Task[]
  taskHref: (id: string) => string
  highlightedId: string | null
}

function groupByDeadline(tasks: Task[]) {
  const groups = new Map<string, Task[]>()
  const unscheduled: Task[] = []
  for (const task of tasks) {
    const key = scheduledDay(task)
    if (!key) {
      unscheduled.push(task)
      continue
    }
    const group = groups.get(key)
    if (group) group.push(task)
    else groups.set(key, [task])
  }
  for (const group of groups.values()) {
    group.sort((a, b) => Date.parse(a.scheduled_at!) - Date.parse(b.scheduled_at!))
  }
  return { groups, unscheduled, dates: [...groups.keys()].sort() }
}

const clock = new Intl.DateTimeFormat("ja-JP", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })

export function TaskTimeline({ tasks, taskHref, highlightedId }: Props) {
  const navigation = useTimelinePeriod()
  const { period } = navigation
  const [today, setToday] = useState(() => dayKey(new Date()))
  useEffect(() => {
    const midnight = addDays(startOfDay(new Date()), 1)
    const timer = window.setTimeout(() => setToday(dayKey(new Date())), midnight.getTime() - Date.now())
    return () => window.clearTimeout(timer)
  }, [today])
  const { groups, dates, unscheduled } = useMemo(() => groupByDeadline(tasks), [tasks])
  if (!tasks.length) return null

  const days = period.days.map(dayKey)
  const end = dayKey(period.end)
  const counts = days.map(key => groups.get(key)?.length ?? 0)
  const max = Math.max(...counts)
  const visible = days.filter(key => groups.has(key))

  function row(task: Task) {
    const key = scheduledDay(task)
    const overdue = key && key < today && task.status !== "approved"
    const projectName = task.project_id ? task.project_name : "プロジェクト未設定"
    const content = <>
      {key && <time className="shrink-0 text-sm tabular-nums text-text-secondary" dateTime={task.scheduled_at!}>{clock.format(new Date(task.scheduled_at!))}</time>}
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 text-sm font-semibold text-text-primary [overflow-wrap:anywhere]">{task.title}</span>
        <span className="mt-1 flex flex-wrap gap-x-2 text-xs text-text-secondary">
          {overdue && <span className="text-status-failed">期限切れ</span>}
          {task.offline_pending && <span className="text-status-pending">送信待ち</span>}
          {projectName && <span className="truncate">{projectName}</span>}
        </span>
      </span>
      <span className="max-w-[38%] [overflow-wrap:anywhere] [&>span]:h-auto [&>span]:min-h-7 [&>span]:max-w-full">
        <TaskStatusBadge option={task.status_option} status={task.status} />
      </span>
    </>
    const style = `flex min-h-11 items-center gap-3 rounded-lg px-3 py-3 ${task.id === highlightedId ? "bg-sidebar-active" : ""}`
    if (task.id.startsWith("pending-")) return <div key={task.id} className={style}>{content}</div>
    return <Link key={task.id} id={`task-row-${task.id}`} href={taskHref(task.id)} scroll={false} prefetch={false}
      className={`${style} hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand`}>{content}</Link>
  }

  function day(key: string) {
    const date = dateFromKey(key)
    const items = groups.get(key)!
    const year = key.slice(0, 4) === today.slice(0, 4) ? "" : `${date.getFullYear()}年`
    const label = `${year}${date.getMonth() + 1}月${date.getDate()}日（${WEEKDAY_LABELS[date.getDay()]}）`
    return <section key={key} className="relative ml-1 border-l border-border-default pb-4 pl-4 last:pb-0">
      <h3 className={`mb-2 flex items-center gap-2 text-sm font-semibold ${key === today ? "text-brand" : "text-text-primary"}`}>
        <span aria-hidden className={`absolute -left-1.5 size-3 rounded-full ring-4 ring-primary ${key === today ? "bg-brand" : "border-2 border-text-muted bg-primary"}`} />
        <time dateTime={key}>{key === today && "今日 · "}{label}</time>
        <span className="text-xs font-normal text-text-muted">{items.length}件</span>
      </h3>
      <div className="divide-y divide-border-default rounded-xl border border-border-default bg-card">{items.map(row)}</div>
    </section>
  }

  function outside(label: string, keys: string[]) {
    if (!keys.length) return null
    const count = keys.reduce((sum, key) => sum + groups.get(key)!.length, 0)
    const selected = highlightedId && keys.some(key => groups.get(key)!.some(task => task.id === highlightedId))
    return <details open={selected || undefined}>
      <summary className="min-h-11 cursor-pointer rounded-lg py-3 text-sm font-medium text-text-secondary focus-visible:ring-2 focus-visible:ring-brand">{label}（{count}件）</summary>
      {keys.map(day)}
    </details>
  }

  return <section aria-label="タスクのタイムライン" className="min-w-0 space-y-3 pb-16">
    <TimelineControls {...navigation} />
    <div className="rounded-xl border border-border-default bg-card p-3">
      <h2 className="flex items-center justify-between text-xs font-medium text-text-secondary">
        日別のタスク数
        <span>期間内 {counts.reduce((sum, count) => sum + count, 0)}件</span>
      </h2>
      <TimelineAxis ticks={axisTicks(period.days)} dayCount={days.length} todayIndex={days.indexOf(today)} />
      <div aria-hidden className="mt-2 flex h-8 items-end">
        {days.map((key, i) => <div key={key} className="flex h-full min-w-0 flex-1 items-end justify-center">
          <span className={`w-3/4 max-w-6 rounded-sm ${counts[i] ? key === today ? "bg-brand" : "bg-brand/50" : "bg-border-default"}`}
            style={{ height: counts[i] ? `max(4px, ${counts[i] * 100 / max}%)` : 2 }} />
        </div>)}
      </div>
    </div>
    {outside("表示期間より前", dates.filter(key => key < days[0]))}
    {visible.length ? visible.map(day) : <p className="py-3 text-center text-sm text-text-muted">この期間に期限を迎えるタスクはありません。</p>}
    {outside("表示期間より後", dates.filter(key => key >= end))}
    {unscheduled.length > 0 && <section>
      <h3 className="mb-2 text-sm font-semibold text-text-secondary">期限未設定（{unscheduled.length}件）</h3>
      <div className="divide-y divide-border-default rounded-xl border border-border-default bg-card">{unscheduled.map(row)}</div>
    </section>}
  </section>
}
