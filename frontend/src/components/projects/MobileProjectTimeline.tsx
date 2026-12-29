import Link from "next/link"
import { useId, useState, type CSSProperties } from "react"
import { ArrowUpRight, ChevronRight, Clock3 } from "lucide-react"
import { TaskStatusBadge } from "@/components/tasks/TaskStatusBadge"
import { dayKey } from "@/lib/calendar/dates"
import { projectListTaskProgress } from "@/lib/projects/project-list-meta"
import { isOverdue, mobileProjectTrack, mobileTimelineGroups, scheduledDay, type TimelineWindow } from "@/lib/projects/timeline"
import type { ProjectTimeline, ProjectTimelineProject, ProjectTimelineTask } from "@/types/project"

type Props = ProjectTimeline & {
  period: TimelineWindow
  today: Date
  concentrations: Map<string, number>
  onSelect: (task: ProjectTimelineTask) => void
}

function shortDate(day: string) {
  const [, month, date] = day.split("-")
  return `${Number(month)}/${Number(date)}`
}

function dateRange(start: string, end: string, days?: string[]) {
  const inView = days && start >= days[0] && end <= days[days.length - 1]
  const sameYear = start.slice(0, 4) === end.slice(0, 4)
  const first = inView ? shortDate(start) : start.replaceAll("-", "/")
  const last = inView || sameYear ? shortDate(end) : end.replaceAll("-", "/")
  return start === end ? first : `${first}〜${last}`
}

// Give each tick the same width as the days it represents, including short months.
function axisTicks(days: Date[]) {
  const ticks = []
  for (let index = 0; index < days.length;) {
    const day = days[index]
    const month = days.length > 31
    let size = 1
    if (month) size = new Date(day.getFullYear(), day.getMonth() + 1, 0).getDate()
    else if (days.length > 14) {
      // Merge February's short final interval so each label has at least five cells.
      const remaining = days.length - index
      size = remaining < 10 ? remaining : 5
    }
    const label = month ? `${day.getMonth() + 1}月` : size === 1 ? day.getDate() : `${day.getDate()}–${index + size}`
    ticks.push({ index, size, label })
    index += size
  }
  return ticks
}

export function MobileProjectTimeline({ projects, tasks, concentrations, ...props }: Props) {
  const days = props.period.days.map(dayKey)
  const todayIndex = days.indexOf(dayKey(props.today))
  const ticks = axisTicks(props.period.days)
  // Share exact grid boundaries with the labels, even for unequal time intervals.
  const grid = ticks.map(({ index }) => {
    const position = `${100 * index / days.length}%`
    return `transparent ${position}, var(--color-border-default) ${position} calc(${position} + 1px), transparent calc(${position} + 1px)`
  }).join(", ")
  const clusters = days.filter(day => concentrations.has(day))
  const clusterLabels = clusters.map(day => <span key={day} className="inline-flex items-center gap-1">
    <Clock3 aria-hidden className="size-3" />{shortDate(day)}に{concentrations.get(day)}件集中
  </span>)
  const byProject = new Map<string, ProjectTimelineTask[]>()
  for (const task of tasks) {
    const items = byProject.get(task.project_id)
    if (items) items.push(task)
    else byProject.set(task.project_id, [task])
  }
  const style = { "--timeline-grid": `linear-gradient(to right, ${grid})` } as CSSProperties
  return <section aria-label="プロジェクトごとのタイムライン" style={style} className="mt-3 rounded-xl border border-border-default bg-card tabular-nums">
    <div className="sticky top-0 z-10 rounded-t-xl border-b border-border-default bg-card px-3 pt-3 pb-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="font-semibold text-text-primary">{dateRange(days[0], days[days.length - 1])}</span>
        <span className="flex items-center gap-2 text-text-secondary">
          {todayIndex >= 0 && <span className="inline-flex items-center gap-1"><span aria-hidden className="h-3 w-0.5 bg-brand" />今日</span>}
          <span className="inline-flex items-center gap-1"><span aria-hidden className="size-2 rounded-full bg-brand" />期限</span>
        </span>
      </div>
      <div className="relative mt-2 flex text-center text-xs leading-5 text-text-secondary max-[374px]:tracking-tight">
        {ticks.map(({ index, size, label }) => <span key={index} style={{ width: `${100 * size / days.length}%` }}
          aria-current={todayIndex === index && size === 1 ? "date" : undefined}
          className={`shrink-0 whitespace-nowrap ${size > 1 ? "border-l border-border-default" : ""} ${size === 1 && todayIndex === index ? "rounded bg-brand font-semibold text-brand-foreground" : ""}`}>
          {label}
        </span>)}
        {todayIndex >= 0 && days.length > 14 && <span aria-current="date" aria-label="今日" className="absolute -bottom-1 h-1 w-1 -translate-x-1/2 rounded-full bg-brand" style={{ left: `${(todayIndex + 0.5) * 100 / days.length}%` }} />}
      </div>
    </div>
    {clusters.length > 0 && <div className="flex flex-wrap gap-x-3 gap-y-1 border-b border-border-default bg-status-pending/5 px-3 py-2 text-xs text-status-pending">
      {clusters.length <= 2 ? clusterLabels : <details className="w-full">
        <summary className="min-h-11 cursor-pointer rounded-lg py-3 text-sm focus-visible:ring-2 focus-visible:ring-brand">
          期限が集中する日（{clusters.length}日）
        </summary>
        <div className="flex max-h-32 flex-wrap gap-x-3 gap-y-2 overflow-y-auto">{clusterLabels}</div>
      </details>}
    </div>}
    {projects.map(project => <ProjectRow key={project.id} project={project} tasks={byProject.get(project.id) ?? []}
      days={days} todayIndex={todayIndex} {...props} />)}
  </section>
}

type RowProps = Omit<Props, "projects" | "concentrations"> & { project: ProjectTimelineProject; days: string[]; todayIndex: number }

function ProjectRow({ project, tasks, period, days, todayIndex, today, truncated, onSelect }: RowProps) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const progress = projectListTaskProgress({ ...project, nearest_scheduled_at: null })
  const { span, bar, markers } = mobileProjectTrack(tasks, days)
  const undated = tasks.filter(task => !scheduledDay(task))
  const overdue = tasks.filter(task => isOverdue(task, today)).length
  const groups = open ? mobileTimelineGroups(tasks, period, today) : []
  if (open && undated.length) groups.push({ label: "期限未設定", tasks: undated })
  const todayKey = dayKey(today)
  const markerSize = days.length > 31 ? "h-2 w-0.5" : days.length > 14 ? "size-2 ring-1 ring-card" : "size-2.5 ring-1 ring-card"
  const percent = (offset: number) => `${offset * 100 / days.length}%`

  return <div className="border-b border-border-default last:border-0">
    <button type="button" aria-expanded={open} aria-controls={id} data-mobile-project={project.id}
      onClick={() => setOpen(value => !value)}
      className="block w-full scroll-mt-20 rounded-lg px-3 py-3 text-left hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-inset">
      <span className="flex items-center gap-2">
        <ChevronRight aria-hidden className={`size-4 shrink-0 text-text-secondary ${open ? "rotate-90" : ""}`} />
        <span className={`min-w-0 flex-1 text-sm font-semibold text-text-primary ${open ? "" : "line-clamp-2"}`}>{project.name}</span>
        {progress && <span className="shrink-0 text-xs text-text-secondary">{progress.completed}/{progress.completed + progress.remaining} 完了</span>}
      </span>
      <span aria-hidden className="relative my-2 block h-4 overflow-hidden rounded bg-secondary"
        style={{ backgroundImage: "var(--timeline-grid)" }}>
        {bar && <span className="absolute inset-y-1 rounded-full bg-brand/40" style={{ left: percent(bar.start), width: percent(bar.end - bar.start) }} />}
        {todayIndex >= 0 && <span className="absolute inset-y-0 w-px bg-brand" style={{ left: percent(todayIndex + 0.5) }} />}
        {markers.map(({ index, completed }) => <span key={index} data-deadline-marker={days[index]}
          style={{ left: percent(index + 0.5) }}
          className={`absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full ${markerSize} ${completed ? "border border-text-secondary bg-card" : days[index] < todayKey ? "bg-status-failed" : "bg-brand"}`} />)}
      </span>
      <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-text-secondary">
        {span && <span>{dateRange(span.start, span.end, days)}</span>}
        {span && !markers.length && <span>{truncated ? "取得した範囲では期間内の期限なし" : "期間内の期限なし"}</span>}
        {overdue > 0 && <span className="text-status-failed">期限切れ {overdue}件</span>}
        {undated.length > 0 && <span>期限未設定 {undated.length}件</span>}
        {!tasks.length && (truncated ? "取得した範囲に表示対象なし" : "表示するタスクはありません")}
      </span>
    </button>
    <div hidden={!open} id={id} className="border-t border-border-default bg-secondary px-3">
      {open && <>
        {groups.map(group => <section key={group.label}>
          <h3 className={`pt-3 pb-1 text-xs font-semibold ${group.label === "期限切れ" ? "text-status-failed" : "text-text-secondary"}`}>{group.label}（{group.tasks.length}件）</h3>
          {group.tasks.map(task => <button key={task.id} type="button" data-task-id={task.id} onClick={() => onSelect(task)}
            className="flex min-h-11 w-full scroll-mt-20 items-center gap-2 rounded-lg py-2 text-left hover:bg-hover focus-visible:ring-2 focus-visible:ring-brand">
            <span className="min-w-0 flex-1">
              <span className={`block text-sm ${task.status === "approved" ? "text-text-secondary line-through" : "text-text-primary"}`}>{task.title}</span>
              <span className="text-xs text-text-secondary">{scheduledDay(task)?.replaceAll("-", "/") ?? "期限を設定"}</span>
            </span>
            <span className="max-w-[40%] [&>span]:h-auto [&>span]:min-h-7 [&>span]:max-w-full [&>span]:py-1">
              <TaskStatusBadge option={task.status_option} status={task.status} />
            </span>
          </button>)}
        </section>)}
        <Link href={`/projects/${encodeURIComponent(project.id)}?view=overview`} prefetch={false}
          className="inline-flex min-h-11 items-center gap-1 rounded-lg text-sm font-medium text-brand focus-visible:ring-2 focus-visible:ring-brand">
          プロジェクトを開く<ArrowUpRight aria-hidden className="size-4" />
        </Link>
      </>}
    </div>
  </div>
}
