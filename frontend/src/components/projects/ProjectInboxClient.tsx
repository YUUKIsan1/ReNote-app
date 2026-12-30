"use client"

import { TaskAssistant } from "@/components/assistant/TaskAssistant"
import Link from "next/link"
import { useSearchParams } from "next/navigation"
import { useTaskCreationKey } from "@/lib/tasks/use-task-creation-key"
import { TaskCreatedNotice } from "@/components/tasks/TaskCreatedNotice"
import { useState } from "react"
import { WorkListSurface } from "@/components/tasks/WorkListSurface"
import { useIsDesktop } from "@/lib/use-is-desktop"
import { projectNewPath } from "@/lib/projects/project-view"
import { ProjectShell } from "@/components/projects/ProjectShell"
import { ProjectDetailProvider, ProjectCollectionNotice, useProjectDetail, PROJECT_CONTROL } from "./ProjectDetailProvider"
import { ProjectTaskRow } from "./ProjectTaskRows"

export function ProjectInboxClient({ projectId }: { projectId: string }) {
  const creationKey = useTaskCreationKey(useSearchParams().get("created"))
  return <ProjectDetailProvider projectId={projectId}><ProjectTasksContent key={creationKey ?? "list"} /></ProjectDetailProvider>
}
function ProjectTasksContent() {
  const detail = useProjectDetail()
  const isDesktop = useIsDesktop()
  const createdId = useSearchParams().get("created")
  const { filter, setFilter } = detail
  const [visibleCount, setVisibleCount] = useState(20)
  const { project, tasks, projectId } = detail
  const createdTask = tasks.items.find((task) => task.id === createdId)
  const useTotals = project?.document_count !== undefined
  const all = useTotals ? Object.values(project.task_counts_by_status).reduce((sum, n) => sum + n, 0) : tasks.items.length
  const done = useTotals ? project.task_counts_by_status.approved ?? 0 : tasks.items.filter(task => task.status === "approved").length
  const counts = { all, done, active: all - done }
  const shown = tasks.items.filter((task) => filter === "all" || (filter === "done" ? task.status === "approved" : task.status !== "approved"))
  return <ProjectShell activeView="inbox" projectId={projectId} projectName={project?.name ?? ""} outcome={project?.outcome ?? ""} metadataLoading={!project} canManageInvite={project?.can_manage_invite} statusOptions={project?.status_options}>
    {isDesktop ? <WorkListSurface key={projectId} projectId={projectId} metadataLoading={!project} /> : <div className="space-y-4">
      <TaskAssistant projectId={projectId} />
      {createdTask && <TaskCreatedNotice taskId={createdTask.id} taskTitle={createdTask.title} task={createdTask} />}
      <div className="flex flex-wrap items-center justify-between gap-2"><div aria-label="タスクの絞り込み" className="flex flex-wrap gap-1">{([
        ["all", "すべて"], ["active", "進行中"], ["done", "完了"],
      ] as const).map(([value, label]) => <button key={value} aria-label={label + " " + (tasks.error ? "件数未確認" : tasks.loading ? "読み込み中" : counts[value] + "件")} aria-pressed={filter === value} className={`${PROJECT_CONTROL} action-compact ${filter === value ? "border-brand bg-sidebar-active text-brand" : ""}`} onClick={() => { setFilter(value); setVisibleCount(20) }}>{label}<span aria-hidden className="text-xs tabular-nums">{tasks.error ? "—" : tasks.loading ? "…" : counts[value]}</span></button>)}</div><Link className="action-primary" href={projectNewPath(projectId)}>＋ タスク追加</Link></div>
      <ProjectCollectionNotice collection={tasks} kind="tasks" />
      {shown.slice(0, visibleCount).map((task) => <ProjectTaskRow key={task.id} task={task} />)}
      {(!tasks.error || tasks.error === "created") && !tasks.loading && (shown.length > visibleCount || tasks.more) &&
        <button className={`${PROJECT_CONTROL} w-full`} onClick={() => {
          if (shown.length <= visibleCount) tasks.more?.()
          setVisibleCount(n => n + 20)
        }}>さらに表示する</button>}
      {!tasks.loading && !tasks.error && shown.length === 0 && <p className="rounded-lg border border-border-default bg-card p-4 text-sm text-text-secondary">{filter === "all" ? "タスクはまだありません。「タスク追加」から始めましょう。" : "この条件のタスクはありません。"}</p>}
    </div>}
  </ProjectShell>
}
