"use client"

import Link from "next/link"
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"
import { CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, Clock3, Diamond, SlidersHorizontal } from "lucide-react"
import { MobileProjectTimeline } from "@/components/projects/MobileProjectTimeline"
import { useIsDesktop } from "@/lib/use-is-desktop"
import { ProjectListHeader } from "@/components/projects/ProjectListHeader"
import { TaskStatusBadge } from "@/components/tasks/TaskStatusBadge"
import { ApiException, readFreshBrowserSessionUserId } from "@/lib/api/client"
import { hasPendingTaskDeadline, OUTBOX_FLUSHED_EVENT, TASK_DEADLINE_SYNCED_KEY } from "@/lib/pwa/outbox-sync"
import { fetchProjectTimeline } from "@/lib/api/projects"
import { TASKS_CHANGED_EVENT, updateTask } from "@/lib/api/tasks"
import { dayKey, WEEKDAY_LABELS } from "@/lib/calendar/dates"
import { PROJECTS_CHANGED_EVENT } from "@/lib/projects/events"
import { projectListTaskProgress } from "@/lib/projects/project-list-meta"
import { formatOverviewDate, projectOverviewStatusLabel } from "@/lib/projects/overview-summary"
import { concentrationCounts, isOverdue, projectSpan, scheduledDay, shiftTimeline, timelineWindow, visibleTimelineTasks, type TimelineRange } from "@/lib/projects/timeline"
import { TimelineDeadlinePanel } from "@/components/projects/TimelineDeadlinePanel"
import type { ProjectTimeline, ProjectTimelineProject, ProjectTimelineTask } from "@/types/project"

const isOffline = () => navigator.onLine === false
const CONTROL = "inline-flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-lg border border-border-default px-3 text-sm font-medium text-text-secondary hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand disabled:opacity-50"
const FILTERS = [{ id: "all", label: "すべて" }, { id: "active", label: "進行中" }, { id: "complete", label: "完了" }] as const
const RANGES = [{ id: "2w", label: "2週間" }, { id: "1m", label: "1か月" }, { id: "3m", label: "3か月" }] as const
const projectPath = (id: string) => `/projects/${encodeURIComponent(id)}?view=overview`
function projectStatus(project: ProjectTimelineProject) {
  return projectOverviewStatusLabel(projectListTaskProgress({ ...project, nearest_scheduled_at: null }), project.completed_at)
}

export function ProjectTimelineClient() {
  const [data, setData] = useState<ProjectTimeline | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const isDesktop = useIsDesktop()
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [filter, setFilter] = useState<(typeof FILTERS)[number]["id"]>("active")
  const filterLabel = FILTERS.find(item => item.id === filter)!.label
  const [showCompleted, setShowCompleted] = useState(false)
  const [range, setRange] = useState<TimelineRange>("2w")
  const [anchor, setAnchor] = useState(() => new Date())
  const [today, setToday] = useState(() => new Date())
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveIssue, setSaveIssue] = useState<"offline" | "pending" | "unchecked" | "unavailable" | "failed" | null>(null)
  const [saveMessage, setSaveMessage] = useState<string | null>(null)
  const savingRef = useRef(false)
  const refreshAfterSave = useRef(false)
  const requestVersion = useRef(0)
  const mounted = useRef(false)
  const load = useCallback(() => {
    if (savingRef.current) return
    const version = ++requestVersion.current
    fetchProjectTimeline()
      .then(next => {
        if (mounted.current && version === requestVersion.current) { setData(next); setSelectedId(null) }
      })
      .catch(() => {
        if (mounted.current && version === requestVersion.current) { setData(null); setError(true) }
      })
      .finally(() => {
        if (mounted.current && version === requestVersion.current) setLoading(false)
      })
  }, [])
  // Invalidate the editor immediately so a stale deadline cannot be reused
  // while the timeline is being fetched, or if that request fails.
  const reloadTimeline = useCallback(() => {
    setSelectedId(null)
    setData(null)
    setToday(new Date())
    setError(false)
    setLoading(true)
    load()
  }, [load])
  useEffect(() => {
    mounted.current = true
    void load()
    const refresh = () => { if (savingRef.current) return; setToday(new Date()); setLoading(true); setError(false); void load() }
    const refreshAfterSync = () => {
      // mutateTask emits TASKS_CHANGED_EVENT even for our own failed save.
      // Only defer independent outbox successes during the check or PATCH.
      if (savingRef.current) refreshAfterSave.current = true
      else reloadTimeline()
    }
    const onFlushed = (event: Event) => {
      if ((event as CustomEvent<{ sent: number }>).detail?.sent > 0) refreshAfterSync()
    }
    const onStorage = (event: StorageEvent) => {
      if (event.key === TASK_DEADLINE_SYNCED_KEY && event.newValue === "1") refreshAfterSync()
    }
    // Recompute date-only status at midnight, including a tab left open overnight.
    const tick = window.setInterval(() => setToday(new Date()), 60_000)
    window.addEventListener(OUTBOX_FLUSHED_EVENT, onFlushed)
    window.addEventListener("storage", onStorage)
    window.addEventListener(TASKS_CHANGED_EVENT, refresh)
    window.addEventListener(PROJECTS_CHANGED_EVENT, refresh)
    window.addEventListener("pageshow", refresh)
    return () => {
      mounted.current = false
      requestVersion.current += 1
      window.clearInterval(tick)
      window.removeEventListener(OUTBOX_FLUSHED_EVENT, onFlushed)
      window.removeEventListener("storage", onStorage)
      window.removeEventListener(TASKS_CHANGED_EVENT, refresh)
      window.removeEventListener(PROJECTS_CHANGED_EVENT, refresh)
      window.removeEventListener("pageshow", refresh)
    }
  }, [load, reloadTimeline])

  const projects = data?.projects ?? []
  const active = projects.filter(project => projectStatus(project) === "進行中")
  const complete = projects.filter(project => projectStatus(project) === "完了")
  const unavailable = projects.filter(project => !projectStatus(project))
  const counts = { all: projects.length, active: active.length, complete: complete.length }
  const visible = filter === "all" ? projects : filter === "active" ? active : complete
  const tasks = visibleTimelineTasks(data?.tasks ?? [], visible.map(project => project.id), showCompleted)
  const dated = tasks.filter(task => scheduledDay(task))
  const unscheduled = tasks.filter(task => !scheduledDay(task))
  const concentrations = concentrationCounts(tasks)
  const period = timelineWindow(anchor, range)
  const selected = data?.tasks.find(task => task.id === selectedId) ?? null
  const selectedProject = selected ? projects.find(project => project.id === selected.project_id) : null

  // A sync can close the editor just before or after the save fails. Keep the
  // failure until the user dismisses the editor or selects a fresh task.
  function listMessage() {
    if (saveIssue === "unavailable") return "このタスクは元のプロジェクトで利用できません。最新の一覧から選び直してください。"
    if (!selected && saveIssue === "pending") return "同期後の一覧からタスクを選び直して、期限を確認してください。"
    if (!selected && saveIssue === "failed") return "期限を保存できませんでした。最新の一覧からタスクを選び直して、もう一度お試しください。"
    return null
  }
  const listAlert = listMessage()
  const saveError = saveIssue && saveIssue !== "unavailable" ? {
    offline: "オフラインでは期限を保存できません。接続してからお試しください。",
    pending: "このタスクには未同期の期限変更があります。送信待ちを確認し、同期後にタスクを選び直してください。",
    unchecked: "送信待ちの変更を確認できませんでした。画面を再読み込みしてからお試しください。",
    failed: "期限を保存できませんでした。元の期限に戻しました。接続を確認して再度お試しください。",
  }[saveIssue] : null

  function select(task: ProjectTimelineTask | null) {
    setSaveIssue(null)
    setSaveMessage(null)
    setSelectedId(task?.id ?? null)
  }
  async function saveDeadline(task: ProjectTimelineTask, scheduledAt: string) {
    if (savingRef.current) return
    setSaveMessage(null)
    if (isOffline()) { setSaveIssue("offline"); return }
    savingRef.current = true
    setSaving(true)
    setSaveIssue(null)
    ++requestVersion.current
    setLoading(false)
    const replace = (next: ProjectTimelineTask) => setData(current => current ? { ...current, tasks: current.tasks.map(item => item.id === next.id ? next : item) } : current)
    let optimistic = false
    function invalidateSelection() {
      setSaveIssue("unavailable")
      refreshAfterSave.current = true
    }
    try {
      const owner = await readFreshBrowserSessionUserId()
      if (!mounted.current) return
      if (!owner) { setSaveIssue("unchecked"); return }
      const pending = await hasPendingTaskDeadline(owner, task.id)
      if (!mounted.current) return
      // A sync may have removed the row while we were reading it. In that
      // case the selected date is stale even if the outbox is now empty.
      if (pending || refreshAfterSave.current) { setSaveIssue("pending"); return }
      if (isOffline()) { setSaveIssue("offline"); return }
      optimistic = true
      replace({ ...task, scheduled_at: scheduledAt || null })
      const updated = await updateTask(task.id, { expected_project_id: task.project_id, scheduled_at: scheduledAt }, owner)
      if (!mounted.current) return
      if (updated.id !== task.id || updated.project_id !== task.project_id) {
        invalidateSelection()
        return
      }
      const confirmed = scheduledAt
        ? Math.floor(Date.parse(updated.scheduled_at ?? "") / 1000) === Math.floor(Date.parse(scheduledAt) / 1000)
        : updated.scheduled_at === null
      if (!confirmed) throw new Error("Deadline update mismatch")
      // Keep the optimistic task and its milliseconds. PATCH only acknowledges the deadline.
      setSaveMessage("期限を保存しました")
    } catch (reason) {
      if (!mounted.current) return
      if (!optimistic) {
        setSaveIssue("unchecked")
      } else if (reason instanceof ApiException && (reason.status === 403 || reason.status === 404)) {
        invalidateSelection()
      } else {
        replace(task)
        setSaveIssue("failed")
      }
    } finally {
      savingRef.current = false
      if (mounted.current) {
        setSaving(false)
        if (refreshAfterSave.current) {
          refreshAfterSave.current = false
          reloadTimeline()
        }
      }
    }
  }

  return <div className="mx-auto w-full min-w-0 max-w-[1280px] px-4 pt-4 pb-20 [overflow-wrap:anywhere] md:px-8 md:py-6">
    <ProjectListHeader count={projects.length} view="timeline" filterButton={
      <button type="button" aria-controls="timeline-filters" aria-expanded={filtersOpen}
        aria-label={`絞り込み、${filterLabel}${showCompleted ? "、完了したタスクを表示中" : ""}`}
        className={`inline-flex min-h-11 items-center gap-1 rounded-lg border px-2 text-sm font-medium focus-visible:ring-2 focus-visible:ring-brand md:hidden ${filtersOpen || showCompleted ? "border-brand/40 bg-sidebar-active text-brand" : "border-border-default text-text-secondary"}`}
        onClick={() => setFiltersOpen(open => !open)}>
        <SlidersHorizontal aria-hidden className="size-4" />{filterLabel}
      </button>
    } />
    <p className="mt-4 hidden text-sm leading-6 text-text-secondary md:block">プロジェクトをまたぐ締切を見渡して、期限を調整できます。</p>
    <div id="timeline-filters" className={`mt-3 flex-wrap items-center justify-between gap-x-4 gap-y-1 md:mt-4 md:flex ${filtersOpen ? "flex" : "hidden"}`}>
      <div aria-label="プロジェクトの状態で絞り込み" className="flex flex-wrap gap-2" role="group">
        {FILTERS.map(({ id, label }) => <button aria-label={`${label} ${counts[id]}件`} aria-pressed={filter === id} className={`${CONTROL} ${filter === id ? "border-brand/40 bg-sidebar-active text-brand" : ""}`} key={id} onClick={() => setFilter(id)} type="button">{label}<span aria-hidden className="text-xs tabular-nums">{counts[id]}</span></button>)}
      </div>
      <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm text-text-secondary"><input checked={showCompleted} className="h-5 w-5 accent-brand" onChange={event => setShowCompleted(event.target.checked)} type="checkbox" />完了したタスクを表示</label>
    </div>
    <div className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <p aria-live="polite" className={`text-sm font-medium tabular-nums text-text-primary ${visible.length && !loading && !error ? "sr-only md:not-sr-only" : ""}`}>{formatOverviewDate(period.start.toISOString())}〜{formatOverviewDate(period.days.at(-1)!.toISOString())}</p>
      <div className="flex w-full flex-wrap items-center justify-between gap-2 md:w-auto md:gap-3">
        <div className="flex gap-1">
          <button className={CONTROL} onClick={() => setAnchor(shiftTimeline(period.start, range, -1))} type="button">
            <ChevronLeft aria-hidden className="size-4" /><span className="sr-only">前へ</span>
          </button>
          <button className={CONTROL} onClick={() => { const now = new Date(); setAnchor(now); setToday(now) }} type="button">今日</button>
          <button className={CONTROL} onClick={() => setAnchor(shiftTimeline(period.start, range, 1))} type="button">
            <ChevronRight aria-hidden className="size-4" /><span className="sr-only">次へ</span>
          </button>
        </div>
        <div className="relative shrink-0">
          <select
            aria-label="タイムラインの表示範囲"
            className="h-11 w-28 cursor-pointer appearance-none rounded-lg border border-border-default bg-card pl-3 pr-9 text-base font-medium text-text-primary hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand md:text-sm"
            onChange={event => setRange(event.currentTarget.value as TimelineRange)}
            value={range}
          >
            {RANGES.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
          </select>
          <ChevronDown aria-hidden className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-text-secondary" />
        </div>
      </div>
    </div>
    {listAlert && <p role="alert" aria-live="assertive" className="mt-4 rounded-lg border border-status-failed/30 bg-status-failed/10 p-4 text-sm text-status-failed">{listAlert}</p>}
    {loading && <p className="mt-4 rounded-lg border border-border-default bg-card p-4 text-sm text-text-secondary" role="status">タイムラインを読み込んでいます…</p>}
    {error && <div className="mt-4 rounded-lg border border-status-failed/30 bg-status-failed/10 p-4 text-sm text-status-failed" role="alert"><p>タイムラインを読み込めませんでした。</p><button className={`${CONTROL} mt-3`} data-action="retry-timeline" onClick={() => { setLoading(true); setError(false); void load() }} type="button">再試行する</button></div>}
    {data && !loading && !error && <>
      {data.truncated && <p className="mt-4 rounded-lg border border-border-default p-3 text-sm text-text-secondary" role="status">一部のタスクだけ表示しています。期間帯や集中件数も表示中のタスクが対象です。</p>}
      {unavailable.length > 0 && <div className="mt-4 rounded-lg border border-border-default p-3 text-sm text-text-secondary"><p>進捗情報を表示できないプロジェクトがあります。名前から開けます。状態の件数には含めていません。</p><ul className="mt-2">{unavailable.map(project => <li key={project.id}><Link className="inline-flex min-h-11 items-center rounded-lg underline focus-visible:ring-2 focus-visible:ring-brand" href={projectPath(project.id)}>{project.name}</Link></li>)}</ul></div>}
      {!projects.length ? <p className="mt-4 rounded-lg border border-border-default bg-card p-4 text-sm text-text-secondary">プロジェクトはまだありません。「新規作成」から作れます。</p> : <>
        {!visible.length && <p className="mt-4 text-sm text-text-muted">該当するプロジェクトはありません。</p>}
        {visible.length > 0 && !dated.length && <p className="mt-4 rounded-lg border border-border-default p-4 text-sm text-text-secondary">
          {data.truncated ? "取得した範囲では、表示対象の期限付きタスクはありません。" : "期限付きのタスクはありません。"}
          {isDesktop && (!data.truncated || unscheduled.length > 0) && "期限未設定のタスクから期限を設定できます。"}
          {!isDesktop && unscheduled.length > 0 && "プロジェクト名をタップすると、タスクの期限を設定できます。"}
        </p>}
        {isDesktop ? <>
          {visible.length > 0 && <TimelineDesktop truncated={data.truncated} anchor={anchor} projects={visible} tasks={dated} window={period} today={today} concentrations={concentrations} onSelect={select} />}
          <details className="mt-5 rounded-lg border border-border-default bg-card"><summary className="min-h-11 cursor-pointer rounded-lg px-4 py-3 text-sm font-medium text-text-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand">期限未設定（{data.truncated && "取得した範囲で"}{unscheduled.length}件）</summary><div className="space-y-4 px-3 pb-3">{!unscheduled.length && <p className="py-2 text-sm text-text-muted">{data.truncated ? "取得した範囲では、表示対象の期限未設定のタスクはありません。" : "期限未設定のタスクはありません。"}</p>}{visible.map(project => { const items = unscheduled.filter(task => task.project_id === project.id); return items.length ? <section key={project.id}><Link className="inline-flex min-h-11 items-center text-sm font-medium text-text-primary underline focus-visible:ring-2 focus-visible:ring-brand" href={projectPath(project.id)}>{project.name}</Link><ul className="space-y-2">{items.map(task => <li key={task.id}><TimelineTaskButton task={task} project={project} today={today} onSelect={select} /></li>)}</ul></section> : null })}</div></details>
        </> : visible.length > 0 && <MobileProjectTimeline
          projects={visible} tasks={tasks} period={period} today={today} concentrations={concentrations}
          truncated={data.truncated} onSelect={select} />}
      </>}
    </>}
    {selected && selectedProject && <TimelineDeadlinePanel error={saveError} message={saveMessage} onClose={() => { if (!savingRef.current) select(null) }} onSave={scheduledAt => saveDeadline(selected,scheduledAt)} project={selectedProject} saving={saving} task={selected} today={today} />}
  </div>
}

function Concentration({ day, count, compact = false }: { day: string; count?: number; compact?: boolean }) {
  return count ? <span aria-label={`${day}に未完了の期限が${count}件集中`} className="mb-1 inline-flex items-center gap-1 rounded-md bg-status-pending/10 px-2 py-1 text-xs font-medium text-status-pending">{!compact && <Clock3 aria-hidden className="h-3 w-3" />}{count}件{!compact && "集中"}</span> : null
}
function taskTone(task: ProjectTimelineTask, today: Date) {
  return task.status === "approved" ? "text-status-approved" : isOverdue(task,today) ? "text-status-failed" : "text-brand"
}
function TaskIcon({ task, today }: { task: ProjectTimelineTask; today: Date }) {
  const Icon = task.status === "approved" ? CheckCircle2 : isOverdue(task,today) ? Clock3 : Diamond
  return <Icon aria-hidden className={`h-4 w-4 shrink-0 ${taskTone(task,today)}`} />
}
function TimelineTaskButton({ task, project, today, onSelect }: { task: ProjectTimelineTask; project: ProjectTimelineProject; today: Date; onSelect: (task: ProjectTimelineTask) => void }) {
  return <button className="w-full min-w-0 rounded-lg border border-border-default bg-card p-3 text-left hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand" data-task-id={task.id} onClick={() => onSelect(task)} type="button"><span className="flex items-start gap-2"><span className="mt-1"><TaskIcon task={task} today={today} /></span><span className="min-w-0 flex-1"><span className={`block break-words text-sm font-medium ${task.status === "approved" ? "text-text-muted line-through" : "text-text-primary"}`}>{task.title}</span><span className="mt-2 flex flex-wrap items-center gap-2"><span className="max-w-full break-words rounded-md bg-secondary px-2 py-1 text-xs text-text-secondary">{project.name}</span><span className={`text-xs ${taskTone(task,today)}`}>{isOverdue(task,today) && "期限切れ · "}{task.scheduled_at ? formatOverviewDate(task.scheduled_at) : "期限未設定"}</span><TaskStatusBadge option={task.status_option} status={task.status} /></span></span></span></button>
}

type DesktopProps = { truncated: boolean; anchor: Date; projects: ProjectTimelineProject[]; tasks: ProjectTimelineTask[]; window: ReturnType<typeof timelineWindow>; today: Date; concentrations: Map<string, number>; onSelect: (task: ProjectTimelineTask) => void }
const DAY_WIDTH = 44
const LEFT_WIDTH = 224
function TimelineDesktop({ truncated, anchor, projects, tasks, window, today, concentrations, onSelect }: DesktopProps) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const width = window.days.length * DAY_WIDTH
  const startKey = dayKey(window.start), endKey = dayKey(window.end)
  const positions = new Map(window.days.map((date,index) => [dayKey(date),index * DAY_WIDTH]))
  const todayX = positions.get(dayKey(today))
  const anchorX = positions.get(dayKey(anchor))
  const grid = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const region = grid.current
    if (!region || anchorX === undefined) return
    // Only the date columns scroll. The sticky project column covers the left edge.
    const visibleWidth = region.clientWidth - LEFT_WIDTH
    if (visibleWidth > 0) region.scrollLeft = Math.max(0, anchorX + (DAY_WIDTH - visibleWidth) / 2)
  }, [anchor, anchorX, width])
  const inRange = (task: ProjectTimelineTask) => { const key = scheduledDay(task)!; return key >= startKey && key < endKey }
  return <div ref={grid} aria-label="横軸タイムライン" className="mt-4 hidden max-h-[65vh] min-w-0 overflow-auto overscroll-contain rounded-lg border border-border-default focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand md:block" role="region" tabIndex={0}>
    <div style={{ minWidth: width + LEFT_WIDTH, width: "100%" }}>
      <div className="sticky top-0 z-30 flex border-b border-border-default bg-card">
        <div className="sticky left-0 z-40 flex shrink-0 items-center border-r border-border-default bg-card px-3 text-sm font-medium text-text-secondary" style={{ width: LEFT_WIDTH }}>プロジェクト / 完了率</div>
        <div className="flex min-w-0 flex-1">{window.days.map(date => <div aria-current={dayKey(date) === dayKey(today) ? "date" : undefined} className={`flex min-h-20 shrink-0 flex-col items-center justify-center border-r border-border-default py-2 text-xs ${dayKey(date) === dayKey(today) ? "bg-brand/10 text-brand" : "text-text-secondary"}`} key={dayKey(date)} style={{ minWidth: DAY_WIDTH, width: `${100 / window.days.length}%` }}><span>{date.getMonth()+1}/{date.getDate()}</span><span className="mt-1 text-text-muted">{WEEKDAY_LABELS[date.getDay()]}</span>{dayKey(date) === dayKey(today) && <span className="mt-1 font-medium">今日</span>}<Concentration compact day={dayKey(date)} count={concentrations.get(dayKey(date))} /></div>)}</div>
      </div>
      {projects.map(project => {
        const items = tasks.filter(task => task.project_id === project.id)
        const span = projectSpan(items)
        const pins = items.filter(inRange)
        const lanes = new Map<string, number>()
        const positioned = pins.map(task => { const day = scheduledDay(task)!; const lane = lanes.get(day) ?? 0; lanes.set(day,lane+1); return { task, lane } })
        const height = Math.max(88,...[...lanes.values()].map(count => count * 44 + 16))
        const open = expanded.has(project.id)
        const toggle = () => setExpanded(current => { const next = new Set(current); if (next.has(project.id)) next.delete(project.id); else next.add(project.id); return next })
        const left = span ? Math.max(0,positions.get(span.start) ?? (span.start < startKey ? 0 : width)) : 0
        const right = span ? Math.min(width,(positions.get(span.end) ?? (span.end >= endKey ? width : -DAY_WIDTH)) + DAY_WIDTH) : 0
        const progress = projectListTaskProgress({ ...project, nearest_scheduled_at: null })
        return <section aria-label={`${project.name}の期限`} className="border-b border-border-default" key={project.id}>
          <div className="flex">
            <div className="sticky left-0 z-20 flex shrink-0 items-start gap-1 border-r border-border-default bg-card p-2" style={{ width: LEFT_WIDTH }}>
              <button aria-expanded={open} aria-label={`${project.name}のタスクを${open ? "折りたたむ" : "展開する"}`} className="flex min-h-11 min-w-11 items-center justify-center rounded-lg text-text-secondary hover:bg-hover focus-visible:ring-2 focus-visible:ring-brand" onClick={toggle} type="button">{open ? <ChevronDown aria-hidden className="h-4 w-4" /> : <ChevronRight aria-hidden className="h-4 w-4" />}</button>
              <div className="min-w-0 py-1"><Link className="flex min-h-11 items-center break-words text-sm font-semibold text-text-primary hover:underline focus-visible:ring-2 focus-visible:ring-brand" href={projectPath(project.id)}>{project.name}</Link><p className="text-xs tabular-nums text-text-secondary">{progress ? `${progress.completed}/${progress.completed + progress.remaining} 完了` : "進捗情報なし"}</p>{span && <p className="mt-1 text-xs text-text-muted">{span.start.slice(5).replace("-","/")}〜{span.end.slice(5).replace("-","/")}</p>}</div>
            </div>
            <div className="relative flex-1" style={{ minWidth: width, minHeight: open ? 112 : height, backgroundImage: "linear-gradient(to right, var(--color-border-default) 1px, transparent 1px)", backgroundSize: `${100 / window.days.length}% 100%` }}>
              {todayX !== undefined && <div aria-hidden className="pointer-events-none absolute inset-y-0 z-10 w-px bg-brand/70" style={{ left: `${(todayX + DAY_WIDTH / 2) / width * 100}%` }} />}
              {span && right > left && <div aria-label={`期間 ${span.start}から${span.end}`} className="absolute top-8 h-6 rounded-md border border-brand/30 bg-brand/10" style={{ left: `calc(${left / width * 100}% + 4px)`, width: `calc(${(right-left) / width * 100}% - 8px)` }} />}
              {!open && positioned.map(({task,lane}) => <button aria-label={`${task.title}、${formatOverviewDate(task.scheduled_at)}${isOverdue(task,today) ? "、期限切れ" : task.status === "approved" ? "、完了" : "、期限を変更"}`} className="absolute z-10 flex h-11 w-11 items-center justify-center rounded-lg hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand" data-task-id={task.id} key={task.id} onClick={() => onSelect(task)} style={{ left: `calc(${(positions.get(scheduledDay(task)!)! + DAY_WIDTH / 2) / width * 100}% - 22px)`, top: 16 + lane * 44 }} title={task.title} type="button"><TaskIcon task={task} today={today} /></button>)}
              {!items.length && <span className="absolute left-3 top-4 text-xs text-text-muted">{truncated ? "取得した範囲では、表示対象の期限付きタスクなし" : "期限付きタスクなし"}</span>}
            </div>
          </div>
          {open && items.map(task => <div className="flex border-t border-border-default" key={task.id}>
            <button className="sticky left-0 z-20 min-h-16 shrink-0 border-r border-border-default bg-card px-3 py-2 text-left hover:bg-hover focus-visible:ring-2 focus-visible:ring-brand" data-task-id={task.id} onClick={() => onSelect(task)} style={{ width: LEFT_WIDTH }} type="button"><span className="block break-words text-sm text-text-primary">{task.title}</span><span className={`mt-1 block text-xs ${taskTone(task,today)}`}>{isOverdue(task,today) ? "期限切れ · " : ""}{formatOverviewDate(task.scheduled_at)}{task.status === "approved" ? " · 完了" : ""}</span></button>
            <div className="relative min-h-16 flex-1" style={{ minWidth: width, backgroundImage: "linear-gradient(to right, var(--color-border-default) 1px, transparent 1px)", backgroundSize: `${100 / window.days.length}% 100%` }}>
              {todayX !== undefined && <div aria-hidden className="pointer-events-none absolute inset-y-0 w-px bg-brand/70" style={{ left: `${(todayX + DAY_WIDTH / 2) / width * 100}%` }} />}
              {inRange(task) && <button aria-label={`${task.title}の期限を変更`} className="absolute top-2 flex h-11 w-11 items-center justify-center rounded-lg hover:bg-hover focus-visible:ring-2 focus-visible:ring-brand" onClick={() => onSelect(task)} style={{ left: `calc(${(positions.get(scheduledDay(task)!)! + DAY_WIDTH / 2) / width * 100}% - 22px)` }} type="button"><TaskIcon task={task} today={today} /></button>}
            </div>
          </div>)}
        </section>
      })}
    </div>
  </div>
}
