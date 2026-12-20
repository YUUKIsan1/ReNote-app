"use client"

import Link from "next/link"
import { CheckCircle2, Circle, CalendarDays, ChevronRight } from "lucide-react"
import { TaskStatusBadge } from "@/components/tasks/TaskStatusBadge"
import { formatOverviewDate } from "@/lib/projects/overview-summary"
import type { Task } from "@/types/task"

export function ProjectTaskRow({ task }: { task: Task }) {
  const completed = task.status === "approved"
  return <Link className="flex min-h-11 items-start gap-3 rounded-lg border border-border-default bg-card p-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand" href={`/tasks/${task.id}`}>
    {completed ? <CheckCircle2 aria-hidden className="mt-0.5 h-5 w-5 shrink-0 text-brand" /> : <Circle aria-hidden className="mt-0.5 h-5 w-5 shrink-0 text-text-muted" />}
    <div className="min-w-0 flex-1"><p className={`break-words text-sm font-medium text-text-primary ${completed ? "line-through" : ""}`}>{task.title}</p><div className="mt-2 flex flex-wrap items-center gap-2"><TaskStatusBadge status={task.status} option={task.status_option} />{task.scheduled_at && Number.isFinite(Date.parse(task.scheduled_at)) && <p className="flex items-center gap-1 text-xs text-text-muted"><CalendarDays aria-hidden className="h-3.5 w-3.5" /><span>期限</span><time dateTime={task.scheduled_at}>{formatOverviewDate(task.scheduled_at)}</time></p>}</div></div>
    <ChevronRight aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-text-muted" />
  </Link>
}
