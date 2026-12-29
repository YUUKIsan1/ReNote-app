"use client"

import type { ReactNode } from "react"
import Link from "next/link"
import { GanttChart, List, Plus } from "lucide-react"

export function ProjectListHeader({ count, view, filterButton }: { count: number; view: "list" | "timeline"; filterButton?: ReactNode }) {
  return <>
    <header className="flex items-center justify-between gap-3">
      <div className="flex min-w-0 items-center gap-2">
        <h1 className="text-2xl font-semibold text-text-primary">プロジェクト</h1>
        <span aria-label={`${count}件`} className="rounded-lg bg-sidebar-active px-2 py-1 text-xs font-medium tabular-nums text-text-secondary">{count}</span>
      </div>
      <Link className="action-primary shrink-0" href="/projects?view=create"><Plus aria-hidden className="h-4 w-4" />新規作成</Link>
    </header>
    <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
      <nav aria-label="プロジェクト一覧の表示" className="flex w-fit max-w-full gap-1 rounded-lg border border-border-default bg-card p-1">
        {[{ id: "list", label: "リスト", Icon: List }, { id: "timeline", label: "タイムライン", Icon: GanttChart }].map(({ id, label, Icon }) =>
          <Link aria-current={view === id ? "page" : undefined} className={`inline-flex min-h-11 min-w-11 items-center justify-center gap-1 whitespace-nowrap rounded-lg px-2 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand sm:gap-2 sm:px-3 ${view === id ? "bg-sidebar-active text-brand" : "text-text-secondary hover:bg-hover"}`} href={`/projects?view=${id}`} key={id}><Icon aria-hidden className="hidden h-4 w-4 min-[375px]:block" />{label}</Link>)}
      </nav>
      {filterButton}
    </div>
  </>
}
