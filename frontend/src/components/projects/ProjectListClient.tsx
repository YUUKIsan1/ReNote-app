"use client"

import Link from "next/link"
import { useSearchParams } from "next/navigation"
import { useState } from "react"
import { CalendarDays, CheckCircle2, ChevronRight, Columns2, List, Plus } from "lucide-react"
import { formatOverviewDate, projectOverviewProgress, projectOverviewStatusLabel } from "@/lib/projects/overview-summary"
import { projectListTaskProgress } from "@/lib/projects/project-list-meta"
import type { ProjectListItem } from "@/types/project"

const CONTROL = "inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-lg px-3 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
const FILTERS = [{ id: "all", label: "すべて" }, { id: "active", label: "進行中" }, { id: "complete", label: "完了" }] as const

export function ProjectListClient({ initialProjects }: { initialProjects: ProjectListItem[] }) {
  const params = useSearchParams()
  const board = params.get("view") === "board"
  const [filter, setFilter] = useState<(typeof FILTERS)[number]["id"]>("all")
  const active: ProjectListItem[] = []
  const complete: ProjectListItem[] = []
  const unavailable: ProjectListItem[] = []
  for (const project of initialProjects) {
    const progress = projectListTaskProgress(project)
    const status = projectOverviewStatusLabel(progress, project.completed_at)
    if (!status) unavailable.push(project)
    else if (status === "完了") complete.push(project)
    else active.push(project)
  }
  const counts = { all: initialProjects.length, active: active.length, complete: complete.length }
  const visible = filter === "all" ? initialProjects : filter === "active" ? active : complete

  return <div className="mx-auto w-full min-w-0 max-w-[1120px] px-4 py-4 [overflow-wrap:anywhere] md:px-8 md:py-6">
    <header className="flex items-center justify-between gap-3">
      <div className="flex min-w-0 items-center gap-2">
        <h1 className="text-2xl font-semibold text-text-primary">プロジェクト</h1>
        <span aria-label={`${initialProjects.length}件`} className="rounded-lg bg-sidebar-active px-2 py-1 text-xs font-medium tabular-nums text-text-secondary">{initialProjects.length}</span>
      </div>
      <Link className={`${CONTROL} shrink-0 bg-brand font-semibold text-brand-foreground hover:bg-brand-hover`} href="/projects?view=create"><Plus aria-hidden className="h-4 w-4" />新規作成</Link>
    </header>
    <nav aria-label="プロジェクト一覧の表示" className="mt-4 flex w-fit gap-1 rounded-lg border border-border-default bg-card p-1">
      {[{ label: "リスト", href: "/projects?view=list", Icon: List, selected: !board }, { label: "ボード", href: "/projects?view=board", Icon: Columns2, selected: board }].map(({ label, href, Icon, selected }) => <Link aria-current={selected ? "page" : undefined} className={`${CONTROL} ${selected ? "bg-sidebar-active text-brand" : "text-text-secondary hover:bg-hover"}`} href={href} key={href}><Icon aria-hidden className="h-4 w-4" />{label}</Link>)}
    </nav>
    <div aria-label="プロジェクトの状態で絞り込み" className="mt-4 flex flex-wrap gap-2" role="group">
      {FILTERS.map(({ id, label }) => <button aria-label={`${label} ${counts[id]}件`} aria-pressed={filter === id} className={`${CONTROL} gap-1.5 border ${filter === id ? "border-brand/40 bg-sidebar-active text-brand" : "border-border-default text-text-secondary hover:bg-hover"}`} key={id} onClick={() => setFilter(id)} type="button">{label}<span aria-hidden className="text-xs tabular-nums">{counts[id]}</span></button>)}
    </div>
    {filter === "all" && unavailable.length > 0 && <div className="mt-4 space-y-3">
      <p className="text-sm text-text-secondary">進捗情報を表示できないプロジェクトがあります。名前から開けます。「進行中」「完了」の件数には含めていません。</p>
      {board && <ProjectCards projects={unavailable} label="進捗情報のないプロジェクト" />}
    </div>}
    {board ? (
      <div aria-label="プロジェクトボード" className="mt-4 flex gap-4 overflow-x-auto overscroll-x-contain rounded-lg pb-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand" role="region" tabIndex={0}>
        {["進行中", "完了"].map((status) => {
          const projects = status === "完了" ? (filter === "active" ? [] : complete) : (filter === "complete" ? [] : active)
          return <section aria-label={status} className="w-72 shrink-0 md:min-w-0 md:flex-1" key={status}>
            <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold text-text-primary">{status}<span className="text-xs tabular-nums text-text-secondary">{projects.length}</span></h2>
            <ProjectCards projects={projects} label={`${status}のプロジェクト`} />
          </section>
        })}
      </div>
    ) : initialProjects.length === 0 ? <p className="mt-6 rounded-lg border border-border-default bg-card p-4 text-sm leading-6 text-text-secondary">プロジェクトはまだありません。「新規作成」から、タスクとドキュメントをまとめる場所を作れます。</p> : <div className="mt-4"><ProjectCards projects={visible} label="プロジェクト一覧" /></div>}
  </div>
}

function ProjectCards({ projects, label }: { projects: ProjectListItem[]; label: string }) {
  if (!projects.length) return <p className="rounded-lg border border-border-default p-4 text-sm text-text-muted">該当するプロジェクトはありません。</p>
  return <ul aria-label={label} className="space-y-3">{projects.map((project) => <li key={project.id}><ProjectCard project={project} /></li>)}</ul>
}
function ProjectCard({ project }: { project: ProjectListItem }) {
  const tasks = projectListTaskProgress(project)
  const progress = tasks ? projectOverviewProgress(tasks) : null
  const status = projectOverviewStatusLabel(tasks, project.completed_at)
  const complete = status === "完了"
  const date = tasks ? formatOverviewDate(project.nearest_scheduled_at) : "—"
  return <Link aria-label={`${project.name} を開く`} className="block min-h-11 rounded-lg border border-border-default bg-card p-4 transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand" href={`/projects/${encodeURIComponent(project.id)}?view=overview`}>
    {status && <div className="flex items-center justify-between gap-2">
      <span className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium ${complete ? "bg-status-success/10 text-status-success" : "bg-brand/10 text-brand"}`}>{complete && <CheckCircle2 aria-hidden className="h-3.5 w-3.5" />}{status}</span>
      {progress && <span className="inline-flex items-center gap-1 text-xs tabular-nums text-text-secondary">{progress.completed}/{progress.total} 完了<ChevronRight aria-hidden className="h-4 w-4" /></span>}
    </div>}
    <h3 className={`${status ? "mt-3" : ""} break-words text-base font-semibold ${complete ? "text-text-secondary line-through" : "text-text-primary"}`}>{project.name}</h3>
    {progress && <div aria-label={`${project.name} の進捗`} aria-valuemax={100} aria-valuemin={0} aria-valuenow={progress.percent} className="mt-3 h-1.5 overflow-hidden rounded-lg bg-hover" role="progressbar"><div className={`h-full ${complete ? "bg-status-success" : "bg-brand"}`} style={{ width: `${progress.percent}%` }} /></div>}
    {date !== "—" && <p className="mt-3 flex items-center gap-1.5 text-xs text-text-secondary"><CalendarDays aria-hidden className="h-4 w-4" />期限 <time dateTime={project.nearest_scheduled_at ?? undefined}>{date}</time></p>}
  </Link>
}
