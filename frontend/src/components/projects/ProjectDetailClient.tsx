"use client"

import { useEffect, useMemo, useState, type DragEvent, type ReactNode } from "react"
import Link from "next/link"
import { useSearchParams } from "next/navigation"
import { ArrowLeft, ArrowRight, Clock3, Columns3, FolderKanban, GitBranch, List, Plus, Settings2 } from "lucide-react"
import { fetchProject, fetchProjectTasks } from "@/lib/api/projects"
import { transitionTask } from "@/lib/api/tasks"
import { TaskCreatedNotice } from "@/components/tasks/TaskCreatedNotice"
import { RevisionCountBadge, TaskStatusBadge, TaskStatusPicker } from "@/components/tasks/TaskStatusBadge"
import type { ProjectDetail } from "@/types/project"
import type { DelegationType, ProjectStatusOption, Task, TaskStatus, TaskStatusEvent } from "@/types/task"

const STATUS_GROUPS: { status: TaskStatus; label: string }[] = [
  { status: "pending", label: "Ready" },
  { status: "in_progress", label: "進行中" },
  { status: "failed", label: "Blocked" },
  { status: "waiting_approval", label: "Close待ち" },
  { status: "revising", label: "手直し中" },
  { status: "approved", label: "完了" },
]

const TYPE_LABEL: Record<DelegationType, string> = {
  research: "リサーチ",
  draft: "下書き",
  code: "コード",
  review: "レビュー",
  other: "その他",
}

type ProjectViewMode = "story" | "list" | "board"
type StatusFilter = string

export function ProjectDetailClient({ projectId }: { projectId: string }) {
  const searchParams = useSearchParams()
  const createdTaskId = searchParams.get("created")
  const [project, setProject] = useState<ProjectDetail | null>(null)
  const [tasks, setTasks] = useState<Task[]>([])
  const [draggingTaskId, setDraggingTaskId] = useState<string | null>(null)
  const [viewMode, setViewMode] = useState<ProjectViewMode>("story")
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("")
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const filterGroups = useMemo(
    () => project?.status_options?.length
      ? project.status_options.map((option) => ({ status: option.canonical_status, label: option.name, option }))
      : STATUS_GROUPS.map((group) => ({ ...group, option: undefined })),
    [project],
  )
  const filteredTasks = useMemo(
    () => statusFilter ? tasks.filter((task) => task.status_option?.id === statusFilter || (!task.status_option && task.status === statusFilter)) : tasks,
    [statusFilter, tasks],
  )
  const grouped = useMemo(
    () => filterGroups.map((group) => ({
      ...group,
      tasks: filteredTasks.filter((task) => group.option ? task.status_option?.id === group.option.id : task.status === group.status),
    })),
    [filterGroups, filteredTasks],
  )
  const visibleGrouped = useMemo(
    () => statusFilter ? grouped.filter((group) => (group.option?.id ?? group.status) === statusFilter) : grouped,
    [grouped, statusFilter],
  )
  const statusCounts = useMemo(
    () => filterGroups.reduce((counts, group) => {
      counts[group.option?.id ?? group.status] = tasks.filter((task) => group.option ? task.status_option?.id === group.option.id : task.status === group.status).length
      return counts
    }, {} as Record<string, number>),
    [filterGroups, tasks],
  )
  const createdTask = useMemo(
    () => (createdTaskId ? tasks.find((task) => task.id === createdTaskId) : undefined),
    [createdTaskId, tasks],
  )

  useEffect(() => {
    const saved = window.localStorage.getItem(`renote:project-view:${projectId}`)
    if (saved !== "board" && saved !== "story" && saved !== "list") return

    const frame = window.requestAnimationFrame(() => setViewMode(saved))
    return () => window.cancelAnimationFrame(frame)
  }, [projectId])

  useEffect(() => {
    let active = true

    Promise.all([fetchProject(projectId), fetchProjectTasks(projectId)])
      .then(([projectData, taskData]) => {
        if (!active) return
        setProject(projectData)
        setTasks(taskData.tasks)
        setError(null)
      })
      .catch((fetchError: unknown) => {
        if (active) setError(fetchError instanceof Error ? fetchError.message : "プロジェクトを取得できませんでした")
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => {
      active = false
    }
  }, [projectId])

  function updateViewMode(mode: ProjectViewMode) {
    setViewMode(mode)
    window.localStorage.setItem(`renote:project-view:${projectId}`, mode)
  }

  async function moveTaskToStatus(taskId: string, status: TaskStatus) {
    const currentTask = tasks.find((task) => task.id === taskId)
    if (!currentTask || currentTask.status === status) return

    setTasks((items) => items.map((task) => (
      task.id === taskId ? { ...task, status } : task
    )))
    setError(null)

    try {
      const updated = await transitionTask(taskId, status)
      setTasks((items) => items.map((task) => (task.id === taskId ? updated : task)))
    } catch (transitionError) {
      setTasks((items) => items.map((task) => (task.id === taskId ? currentTask : task)))
      setError(
        transitionError instanceof Error
          ? transitionError.message
          : "ステータスを更新できませんでした",
      )
    }
  }

  async function moveTaskToOption(taskId: string, option: ProjectStatusOption) {
    const currentTask = tasks.find((task) => task.id === taskId)
    if (!currentTask || currentTask.status_option?.id === option.id) return
    setTasks((items) => items.map((task) => task.id === taskId ? { ...task, status: option.canonical_status, status_option: option } : task))
    try {
      const updated = await transitionTask(taskId, option.canonical_status, option.id)
      setTasks((items) => items.map((task) => (task.id === taskId ? updated : task)))
    } catch (transitionError) {
      setTasks((items) => items.map((task) => (task.id === taskId ? currentTask : task)))
      setError(transitionError instanceof Error ? transitionError.message : "ステータスを更新できませんでした")
    }
  }

  function handleDrop(event: DragEvent<HTMLElement>, group: { status: TaskStatus; option?: ProjectStatusOption }) {
    event.preventDefault()
    if (!draggingTaskId) return

    if (group.option) {
      void moveTaskToOption(draggingTaskId, group.option)
    } else {
      void moveTaskToStatus(draggingTaskId, group.status)
    }
    setDraggingTaskId(null)
  }

  if (loading) {
    return (
      <div className="mx-auto w-full max-w-[1120px] px-6 py-8 md:px-8">
        <div className="h-48 rounded-lg border border-border-default bg-card" />
      </div>
    )
  }

  if (error || !project) {
    return (
      <div className="mx-auto w-full max-w-[1120px] px-6 py-8 md:px-8">
        <div className="rounded-lg border border-status-failed/30 bg-status-failed/10 p-5 text-sm text-status-failed">
          {error ?? "プロジェクトを取得できませんでした"}
        </div>
      </div>
    )
  }

  return (
    <div className="mx-auto w-full max-w-[1120px] px-6 py-8 md:px-8">
      <Link
        href="/projects"
        className="inline-flex items-center gap-2 text-sm font-medium text-text-secondary transition-colors hover:text-text-primary"
      >
        <ArrowLeft className="h-4 w-4" />
        プロジェクト一覧へ戻る
      </Link>

      <section className="mt-6 rounded-lg border border-border-default bg-card p-6">
        <div className="flex flex-col gap-5 md:flex-row md:items-start md:justify-between">
          <div className="min-w-0">
            <p className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-text-muted">
              <FolderKanban className="h-3.5 w-3.5" />
              プロジェクトの概要
            </p>
            <h1 className="mt-3 truncate text-3xl font-semibold text-text-primary">{project.name}</h1>
            <p className="mt-3 max-w-3xl text-sm leading-7 text-text-secondary">
              {project.description || "説明なし"}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link
              href={`/projects/${project.id}/new`}
              className="inline-flex h-10 items-center gap-2 rounded-lg bg-brand px-4 text-sm font-semibold text-brand-foreground transition-colors hover:bg-brand-hover"
            >
              <Plus className="h-4 w-4" />
              作成
            </Link>
            <Link
              href={`/tasks?project_id=${project.id}`}
              className="inline-flex h-10 items-center gap-2 rounded-lg border border-border-default px-4 text-sm font-semibold text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
            >
              横断一覧で見る
              <ArrowRight className="h-4 w-4" />
            </Link>
          </div>
        </div>

        <div className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Stat label="対応中" value={project.active_task_count} />
          <Stat label="承認待ち" value={project.awaiting_approval_count} />
          <Stat label="修正中" value={project.task_counts_by_status.revising} />
          <Stat label="承認済み" value={project.task_counts_by_status.approved} />
        </div>
      </section>

      <div className="mt-6 flex flex-col gap-3 border-b border-border-default pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-text-muted">
            <Settings2 className="h-3.5 w-3.5" />
            VIEW
          </p>
          <h2 className="mt-1 text-lg font-semibold text-text-primary">見方</h2>
        </div>
        <div className="inline-grid grid-cols-3 rounded-lg border border-border-default bg-card p-1">
          <button
            className={`inline-flex h-9 items-center justify-center gap-2 rounded-md px-3 text-sm font-semibold transition-colors ${
              viewMode === "story"
                ? "bg-sidebar-active text-text-primary"
                : "text-text-secondary hover:bg-hover hover:text-text-primary"
            }`}
            onClick={() => updateViewMode("story")}
            type="button"
          >
            <GitBranch className="h-4 w-4" />
            ストーリー
          </button>
          <button
            className={`inline-flex h-9 items-center justify-center gap-2 rounded-md px-3 text-sm font-semibold transition-colors ${
              viewMode === "list"
                ? "bg-sidebar-active text-text-primary"
                : "text-text-secondary hover:bg-hover hover:text-text-primary"
            }`}
            onClick={() => updateViewMode("list")}
            type="button"
          >
            <List className="h-4 w-4" />
            一覧
          </button>
          <button
            className={`inline-flex h-9 items-center justify-center gap-2 rounded-md px-3 text-sm font-semibold transition-colors ${
              viewMode === "board"
                ? "bg-sidebar-active text-text-primary"
                : "text-text-secondary hover:bg-hover hover:text-text-primary"
            }`}
            onClick={() => updateViewMode("board")}
            type="button"
          >
            <Columns3 className="h-4 w-4" />
            ボード
          </button>
        </div>
      </div>

      {createdTaskId && (
        <div className="mt-6">
          <TaskCreatedNotice taskId={createdTaskId} taskTitle={createdTask?.title} task={createdTask} />
        </div>
      )}

      <section className="mt-6 rounded-lg border border-border-default bg-card p-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-sm font-semibold text-text-primary">タスクを絞り込む</h2>
            <p className="mt-1 text-xs text-text-muted">ステータスを選ぶと、このプロジェクトの該当タスクだけを確認できます。</p>
          </div>
          <div aria-label="タスクのステータスで絞り込む" className="flex max-w-full gap-1 overflow-x-auto rounded-lg border border-border-default bg-primary p-1" role="radiogroup">
            <StatusFilterTab count={tasks.length} selected={statusFilter === ""} onClick={() => setStatusFilter("")}>
              すべて
            </StatusFilterTab>
            {filterGroups.map((group) => {
              const filterKey = group.option?.id ?? group.status
              return (
              <StatusFilterTab
                count={statusCounts[filterKey]}
                key={filterKey}
                selected={statusFilter === filterKey}
                status={group.status}
                onClick={() => setStatusFilter(filterKey)}
              >
                {group.label}
              </StatusFilterTab>
              )
            })}
          </div>
        </div>
      </section>

      <div className="mt-6 space-y-6">
        {viewMode === "story" ? (
          <TaskStory tasks={filteredTasks} highlightedTaskId={createdTaskId} statusFilter={project?.status_options?.find((option) => option.id === statusFilter)?.canonical_status ?? ""} />
        ) : viewMode === "list" ? (
          <ProjectTaskTable
            highlightedTaskId={createdTaskId}
            onStatusChange={moveTaskToOption}
            statusOptions={project.status_options}
            tasks={filteredTasks}
          />
        ) : (
          <div className="grid gap-3 overflow-x-auto pb-2 lg:grid-cols-6">
            {visibleGrouped.map((group) => (
              <section
                className="min-w-[240px] rounded-lg border border-border-default bg-card p-3"
                key={group.option?.id ?? group.status}
                onDragOver={(event) => event.preventDefault()}
                onDrop={(event) => handleDrop(event, group)}
              >
                <div className="mb-3 flex items-center justify-between">
                  <h2 className="text-xs font-semibold uppercase tracking-[0.16em] text-text-muted">
                    {group.label}
                  </h2>
                  <span className="rounded-full bg-hover px-2 py-0.5 text-xs text-text-muted">
                    {group.tasks.length}
                  </span>
                </div>
                <div className="space-y-2">
                  {group.tasks.length === 0 ? (
                    <div className="rounded-md border border-dashed border-border-default p-4 text-xs text-text-muted">
                      空
                    </div>
                  ) : (
                    group.tasks.map((task) => (
                      <BoardTaskCard
                        highlighted={task.id === createdTaskId}
                        key={task.id}
                        task={task}
                        onDragStart={() => setDraggingTaskId(task.id)}
                      />
                    ))
                  )}
                </div>
              </section>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

function ProjectTaskTable({
  highlightedTaskId,
  onStatusChange,
  statusOptions,
  tasks,
}: {
  highlightedTaskId: string | null
  onStatusChange: (taskId: string, option: ProjectStatusOption) => Promise<void>
  statusOptions: ProjectStatusOption[]
  tasks: Task[]
}) {
  if (tasks.length === 0) {
    return <div className="rounded-lg border border-dashed border-border-default bg-card p-8 text-center text-sm text-text-muted">条件に合う作業はありません。</div>
  }

  return (
    <div className="overflow-x-auto rounded-lg border border-border-default bg-card">
      <table aria-label="プロジェクト内の作業一覧" className="w-full min-w-[620px] border-collapse text-left">
        <caption className="sr-only">プロジェクト内の作業一覧</caption>
        <thead>
          <tr className="border-b border-border-default text-xs font-semibold text-text-muted">
            <th className="w-[54%] px-4 py-3 sm:px-5" scope="col">名前</th>
            <th className="w-[22%] px-4 py-3 sm:px-5" scope="col">ステータス</th>
            <th className="w-[12%] px-4 py-3 sm:px-5" scope="col">修正</th>
            <th className="w-[12%] px-4 py-3 sm:px-5" scope="col">種別</th>
          </tr>
        </thead>
        <tbody>
          {tasks.map((task) => (
            <tr className={`border-b border-border-default last:border-b-0 transition-colors hover:bg-hover/40 ${task.id === highlightedTaskId ? "bg-brand/5" : ""}`} key={task.id}>
              <td className="px-4 py-3 sm:px-5">
                <Link className="block truncate text-sm font-semibold text-text-primary hover:text-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40" href={`/tasks/${task.id}`}>
                  {task.title}
                </Link>
                {task.objective && <p className="mt-1 truncate text-xs text-text-muted">{task.objective}</p>}
              </td>
              <td className="px-4 py-3 sm:px-5">
                {statusOptions.length > 0 ? <TaskStatusPicker options={statusOptions} onChange={(option) => onStatusChange(task.id, option)} task={task} /> : <TaskStatusBadge option={task.status_option} status={task.status} />}
              </td>
              <td className="px-4 py-3 sm:px-5"><RevisionCountBadge count={task.revision_count} /></td>
              <td className="px-4 py-3 text-xs text-text-muted sm:px-5">{TYPE_LABEL[task.delegation_type]}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function BoardTaskCard({
  highlighted = false,
  task,
  onDragStart,
}: {
  highlighted?: boolean
  task: Task
  onDragStart: () => void
}) {
  return (
    <article
      className={`cursor-grab rounded-md border bg-primary p-3 transition-colors active:cursor-grabbing ${
        highlighted
          ? "border-brand/60 ring-2 ring-brand/20"
          : "border-border-default hover:border-brand/40 hover:bg-hover/50"
      }`}
      draggable
      onDragStart={onDragStart}
    >
      <div className="flex flex-wrap gap-1.5">
        <TaskStatusBadge option={task.status_option} status={task.status} />
        <RevisionCountBadge count={task.revision_count} />
      </div>
      <Link
        className="mt-3 block text-sm font-semibold leading-5 text-text-primary transition-colors hover:text-brand"
        href={`/tasks/${task.id}`}
      >
        {task.title}
      </Link>
      <p className="mt-2 text-xs text-text-muted">{TYPE_LABEL[task.delegation_type]}</p>
    </article>
  )
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-md border border-border-default bg-primary p-4">
      <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-text-muted">
        {label}
      </p>
      <p className="mt-2 text-2xl font-semibold text-text-primary">{value}</p>
    </div>
  )
}

function StatusFilterTab({
  children,
  count,
  onClick,
  selected,
  status,
}: {
  children: ReactNode
  count: number
  onClick: () => void
  selected: boolean
  status?: TaskStatus
}) {
  return (
    <button
      aria-checked={selected}
      className={`inline-flex h-9 shrink-0 items-center gap-1.5 rounded-md px-3 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 ${
        selected
          ? "bg-brand text-brand-foreground"
          : "text-text-muted hover:bg-hover hover:text-text-primary"
      }`}
      onClick={onClick}
      role="radio"
      type="button"
    >
      {status && <span aria-hidden className={`h-2 w-2 rounded-full ${statusDotClass(status)}`} />}
      {children}
      <span className={selected ? "text-brand-foreground/75" : "text-text-muted/75"}>{count}</span>
    </button>
  )
}

function statusDotClass(status: TaskStatus) {
  if (status === "approved") return "bg-status-approved"
  if (status === "failed") return "bg-status-failed"
  if (status === "in_progress") return "bg-status-running"
  if (status === "revising") return "bg-status-revising"
  return "bg-status-pending"
}

function TaskStory({
  tasks,
  highlightedTaskId,
  statusFilter,
}: {
  tasks: Task[]
  highlightedTaskId: string | null
  statusFilter: StatusFilter
}) {
  const orderedEvents = useMemo(
    () => tasks
      .flatMap((task) => {
        const events: TaskStatusEvent[] = task.status_events?.length
          ? task.status_events
          : [{
              id: `${task.id}-created`,
              event_type: "created",
              from_status: null,
              to_status: task.status,
              created_at: task.created_at,
            }]
        return events.map((event) => ({ event, task }))
      })
      .sort((left, right) => Date.parse(left.event.created_at) - Date.parse(right.event.created_at)),
    [tasks],
  )

  if (orderedEvents.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-border-default bg-card p-8 text-center">
        <p className="text-sm text-text-secondary">
          {statusFilter ? "選択したステータスの作業はありません。" : "このプロジェクトにはまだ作業がありません。"}
        </p>
        <p className="mt-2 text-xs text-text-muted">
          {statusFilter ? "フィルターを変更すると、他のステータスの作業を確認できます。" : "最初の作業を作成すると、ここにストーリーが表示されます。"}
        </p>
      </div>
    )
  }

  return (
    <ol aria-label="プロジェクトの作業ストーリー" className="relative ml-3 border-l border-border-default pl-6 sm:ml-5 sm:pl-8">
      {orderedEvents.map(({ event, task }) => {
        const isHighlighted = task.id === highlightedTaskId
        const context = task.objective || task.source_memo_text
        const eventLabel = event.event_type === "created"
          ? "作業を作成"
          : `ステータスを${statusLabel(event.to_status)}へ変更`
        return (
          <li className="relative pb-6 last:pb-0 sm:pb-8" key={event.id}>
            <span
              aria-hidden
              className={`absolute -left-[calc(0.75rem+1px)] top-1.5 h-3 w-3 rounded-full border-2 border-card ${
                event.to_status === "approved" ? "bg-status-success" : "bg-brand"
              }`}
            />
            <article
              className={`rounded-lg border bg-card p-4 transition-colors sm:p-5 ${
                isHighlighted
                  ? "border-brand/60 ring-2 ring-brand/20"
                  : "border-border-default hover:border-brand/30"
              }`}
            >
              <div className="flex flex-wrap items-center gap-2 text-xs text-text-muted">
                <Clock3 aria-hidden className="h-3.5 w-3.5" />
                <time dateTime={event.created_at}>{formatStoryDate(event.created_at)}</time>
                <span aria-hidden>·</span>
                <span>{eventLabel}</span>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <TaskStatusBadge status={event.to_status} />
                <RevisionCountBadge count={task.revision_count} />
              </div>
              <Link
                className="mt-3 block text-base font-semibold leading-6 text-text-primary transition-colors hover:text-brand"
                href={`/tasks/${task.id}`}
              >
                {task.title}
              </Link>
              {context && <p className="mt-2 line-clamp-2 text-sm leading-6 text-text-secondary">{context}</p>}
              <div className="mt-4 flex flex-wrap gap-x-4 gap-y-1 text-xs text-text-muted">
                {task.scheduled_at && <span>予定 {formatStoryDate(task.scheduled_at)}</span>}
                {task.approved_at && <span>承認 {formatStoryDate(task.approved_at)}</span>}
              </div>
            </article>
          </li>
        )
      })}
    </ol>
  )
}

function formatStoryDate(value: string) {
  return new Intl.DateTimeFormat("ja-JP", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value))
}

function statusLabel(status: TaskStatus) {
  return STATUS_GROUPS.find((group) => group.status === status)?.label ?? status
}
