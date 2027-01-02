"use client"

import { isPostsEnabled } from "@/lib/launch-flags"
import Link from "next/link"
import { useEffect, useState } from "react"
import { ArrowRight, ChevronDown } from "lucide-react"
import { summarizeProjectTaskStatuses } from "@/lib/projects/progress-summary"
import {
  readProgressSummaryCollapsed,
  writeProgressSummaryCollapsed,
} from "@/lib/projects/progress-summary-collapse"
import type { ProjectProductionProgress } from "@/types/project"
import type { TaskStatus } from "@/types/task"

interface ProgressMetric {
  label: string
  value: number
  urgent?: boolean
}

export function ProjectProgressSummary({
  production,
  projectId,
  taskStatuses,
}: {
  production: ProjectProductionProgress
  projectId: string
  taskStatuses: TaskStatus[]
}) {
  const tasks = summarizeProjectTaskStatuses(taskStatuses)
  const [collapsed, setCollapsed] = useState(false)

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      setCollapsed(readProgressSummaryCollapsed(projectId, window.localStorage))
    })

    return () => window.cancelAnimationFrame(frame)
  }, [projectId])
  const taskMetrics: ProgressMetric[] = [
    { label: "Ready", value: tasks.ready },
    { label: "進行中", value: tasks.in_progress },
    { label: "Blocked", value: tasks.blocked, urgent: tasks.blocked > 0 },
    { label: "Close待ち", value: tasks.close_waiting },
  ]
  const productionMetrics: ProgressMetric[] = [
    { label: "下書き", value: production.drafts },
    { label: "レビュー待ち", value: production.review_waiting },
  ]
  if (isPostsEnabled()) {
    productionMetrics.push(
      { label: "公開可", value: production.ready_to_publish },
      { label: "公開済み", value: production.published },
    )
  }

  function toggleCollapsed() {
    const next = !collapsed
    setCollapsed(next)
    writeProgressSummaryCollapsed(projectId, next, window.localStorage)
  }

  return (
    <section aria-labelledby="project-progress-title" className="mb-6 rounded-lg border border-border-default bg-card">
      <header className="flex flex-wrap items-end justify-between gap-3 px-4 py-4">
        <div className="min-w-0 flex-1">
          <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-text-muted">
            WORKSPACE
          </p>
          <h2 className="mt-1 text-base font-semibold text-text-primary" id="project-progress-title">
            進捗サマリー
          </h2>
        </div>
        <div className="flex items-center gap-3">
          <p className="text-sm text-text-secondary">
            残件 <span className="ml-1 text-xl font-semibold tabular-nums text-text-primary">{tasks.remaining}</span>
          </p>
          <button
            aria-controls="project-progress-body"
            aria-expanded={!collapsed}
            className="grid h-11 w-11 shrink-0 place-items-center rounded-md text-text-muted md:h-9 md:w-9 transition-colors hover:bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
            onClick={toggleCollapsed}
            type="button"
          >
            <ChevronDown
              aria-hidden
              className={`h-4 w-4 transition-transform duration-150 ${collapsed ? "-rotate-90" : ""}`}
            />
            <span className="sr-only">{collapsed ? "進捗サマリーを開く" : "進捗サマリーを閉じる"}</span>
          </button>
        </div>
      </header>

      {collapsed ? null : (
        <div className="grid border-t border-border-default lg:grid-cols-2 lg:divide-x lg:divide-border-default" id="project-progress-body">
          <ProgressGroup metrics={taskMetrics} title="作業状況" />
          <div className="border-t border-border-default lg:border-t-0">
            <ProgressGroup
              actionHref={`/documents?project_id=${encodeURIComponent(projectId)}`}
              actionLabel="ドキュメントを見る"
              metrics={productionMetrics}
              title="制作進行"
            />
          </div>
        </div>
      )}
    </section>
  )
}

function ProgressGroup({
  actionHref,
  actionLabel,
  metrics,
  title,
}: {
  actionHref?: string
  actionLabel?: string
  metrics: ProgressMetric[]
  title: string
}) {
  return (
    <div className="p-4">
      <div className="flex min-h-8 items-center justify-between gap-3">
        <h3 className="text-sm font-semibold text-text-primary">{title}</h3>
        {actionHref && actionLabel && (
          <Link
            className="inline-flex items-center gap-1 text-xs font-medium text-text-secondary transition-colors hover:text-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
            href={actionHref}
          >
            {actionLabel}
            <ArrowRight aria-hidden className="h-3.5 w-3.5" />
          </Link>
        )}
      </div>
      <dl className={`mt-3 grid grid-cols-2 gap-x-4 gap-y-4 ${metrics.length > 2 ? "sm:grid-cols-4" : ""}`}>
        {metrics.map((metric) => (
          <div key={metric.label}>
            <dt className="text-xs text-text-muted">{metric.label}</dt>
            <dd
              className={`mt-1 text-lg font-semibold tabular-nums ${
                metric.urgent ? "text-status-failed" : "text-text-primary"
              }`}
            >
              {metric.value}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  )
}
