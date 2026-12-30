"use client"

import { TaskAssistant } from "@/components/assistant/TaskAssistant"
import { ActionLabel } from "@/components/common/ActionFeedback"
import Link from "next/link"
import { useEffect, useMemo, useRef, useState } from "react"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { CircleAlert, GitCommitHorizontal, ListChecks, Plus } from "lucide-react"
import { deleteTask, fetchTask, fetchTasks, transitionTask } from "@/lib/api/tasks"
import { fetchProjectTasks } from "@/lib/api/projects"
import { useTaskListRevision } from "@/lib/tasks/use-task-list-revision"
import { projectNewPath } from "@/lib/projects/project-view"
import {
  mergeCreatedTask,
  shouldFetchCreatedTask,
  shouldLoadMoreForCreatedTask,
  withoutTaskCreationNotice,
} from "@/lib/tasks/created-task-list"
import { TaskCreatedNotice } from "@/components/tasks/TaskCreatedNotice"
import { TaskFilters } from "@/components/tasks/TaskFilters"
import { TaskTimeline } from "@/components/tasks/TaskTimeline"
import { TaskActionsMenu, TaskListItem } from "@/components/tasks/TaskListItem"
import { useConfirmDialog } from "@/components/common/ConfirmDialogProvider"
import { WorkBoardSurface } from "@/components/tasks/WorkBoardSurface"
import { WorkViewToggle } from "@/components/tasks/WorkViewToggle"
import { useOptionalProjectStatusOptions } from "@/components/projects/ProjectStatusOptionsContext"
import type { WorkView } from "@/lib/tasks/work-view-menu"
import type { DelegationType, ProjectStatusOption, Task, TaskStatus } from "@/types/task"

type ProjectStoryEvent = {
  id: string
  createdAt: string
  eventType: "created" | "status_changed"
  status: TaskStatus
  task: Task
}

const STORY_STATUS_LABEL: Record<TaskStatus, string> = {
  pending: "Ready",
  in_progress: "進行中",
  waiting_approval: "Close待ち",
  approved: "完了",
  revising: "手直し中",
  failed: "Blocked",
}

const ROUTINE_TRANSITION_STATUSES: TaskStatus[] = ["pending", "in_progress", "waiting_approval", "approved"]

function isRoutineTransition(event: ProjectStoryEvent) {
  return event.eventType === "status_changed" && ROUTINE_TRANSITION_STATUSES.includes(event.status)
}

function localDayParts(iso: string) {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) {
    return { key: iso.slice(0, 10), label: iso.slice(0, 10) }
  }

  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, "0")
  const day = String(date.getDate()).padStart(2, "0")

  return {
    key: `${year}-${month}-${day}`,
    label: new Intl.DateTimeFormat("ja-JP", {
      year: "numeric",
      month: "short",
      day: "numeric",
      weekday: "short",
    }).format(date),
  }
}

export function WorkListSurface({ projectId, metadataLoading = false }: { projectId?: string; metadataLoading?: boolean }) {
  const pathname = usePathname()
  const router = useRouter()
  const confirmDelete = useConfirmDialog()
  const query = useSearchParams()
  const searchParams = useMemo(() => {
    // On a direct link the create notice can pin a task outside the requested filters.
    if (projectId || !(query.get("project_id") || query.get("status") || query.get("delegation_type"))) return query
    return withoutTaskCreationNotice(query)
  }, [projectId, query])
  const taskListRevision = useTaskListRevision()
  const sharedStatusOptions = useOptionalProjectStatusOptions()
  const [tasks, setTasks] = useState<Task[]>([])
  const [fetchedStatusOptions, setFetchedStatusOptions] = useState<ProjectStatusOption[]>([])
  const statusOptions = projectId && sharedStatusOptions && !metadataLoading ? sharedStatusOptions.options : fetchedStatusOptions
  const displayTasks = useMemo(() => {
    if (!projectId || !sharedStatusOptions || metadataLoading) return tasks

    const optionsById = new Map(sharedStatusOptions.options.map((option) => [option.id, option]))
    return tasks.map((task) => {
      if (!task.status_option) return task

      return { ...task, status_option: optionsById.get(task.status_option.id) ?? null }
    })
  }, [projectId, sharedStatusOptions, tasks, metadataLoading])
  const [loadedFilterKey, setLoadedFilterKey] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<{ filterKey: string; message: string } | null>(null)
  const requestedView = searchParams.get("view")
  const view: WorkView = projectId
    ? requestedView === "story" ? "story" : "list"
    : requestedView === "board" || requestedView === "timeline" ? requestedView : "list"
  const createdTaskId = searchParams.get("created")
  const filters = useMemo(
    () => ({
      status: (projectId || createdTaskId ? "" : searchParams.get("status") ?? "") as TaskStatus | "",
      delegation_type: (projectId && view === "story") || createdTaskId ? "" : (searchParams.get("delegation_type") ?? "") as DelegationType | "",
      status_option_id: projectId && view !== "story" && !createdTaskId ? searchParams.get("status_option_id") ?? "" : "",
      project_id: projectId ?? searchParams.get("project_id") ?? "",
    }),
    [createdTaskId, projectId, searchParams, view],
  )
  const filterKey = JSON.stringify({ ...filters, view: view === "story" ? "story" : "list" })
  const generation = useRef({ value: 0 })
  const loadedProjectPages = useRef({ filterKey: "", pages: 1 })
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [moreError, setMoreError] = useState<string | null>(null)
  const [deletingTaskId, setDeletingTaskId] = useState<string | null>(null)
  const loading = loadedFilterKey !== filterKey
  const createdTask = useMemo(
    () => (createdTaskId ? displayTasks.find((task) => task.id === createdTaskId) : undefined),
    [createdTaskId, displayTasks],
  )
  const waitingCount = useMemo(
    () => tasks.filter((task) => task.status === "waiting_approval").length,
    [tasks],
  )
  const storyGroups = useMemo(() => {
    if (view !== "story") return []
    const sorted = displayTasks
      .flatMap<ProjectStoryEvent>((task) => {
        if (task.status_events?.length) {
          return task.status_events.map((event) => ({
            id: event.id,
            createdAt: event.created_at,
            eventType: event.event_type,
            status: event.to_status,
            task,
          }))
        }

        return [{
          id: `created-${task.id}`,
          createdAt: task.created_at,
          eventType: "created",
          status: task.status,
          task,
        }]
      })
      .sort((left, right) => new Date(left.createdAt).getTime() - new Date(right.createdAt).getTime())
    const groups: { key: string; label: string; events: ProjectStoryEvent[] }[] = []

    for (const event of sorted) {
      const { key, label } = localDayParts(event.createdAt)
      const current = groups[groups.length - 1]
      if (current?.key === key) {
        current.events.push(event)
      } else {
        groups.push({ key, label, events: [event] })
      }
    }

    return groups
  }, [displayTasks, view])
  const createHref = projectId ? projectNewPath(projectId, "inbox") : "/tasks/new"

  function viewHref(nextView: WorkView) {
    const params = new URLSearchParams(searchParams.toString())
    params.delete("view")
    if (nextView !== "list") params.set("view", nextView)

    const query = params.toString()
    const base = projectId ? pathname : "/tasks"
    return query ? `${base}?${query}` : base
  }

  function taskPeekHref(taskId: string) {
    const params = new URLSearchParams(searchParams.toString())
    params.set("task", taskId)
    return `${pathname}?${params.toString()}`
  }

  function taskReturnHref() {
    const params = withoutTaskCreationNotice(searchParams)
    params.delete("task")
    const query = params.toString()
    return query ? `${pathname}?${query}` : pathname
  }

  function taskEditHref(taskId: string) {
    return `/tasks/${taskId}/edit?return_to=${encodeURIComponent(taskReturnHref())}`
  }

  function projectStatusHref(optionId: string) {
    const params = new URLSearchParams(searchParams.toString())
    params.delete("status")
    if (optionId) params.set("status_option_id", optionId)
    else params.delete("status_option_id")
    const query = params.toString()
    return query ? `${pathname}?${query}` : pathname
  }

  useEffect(() => {
    let active = true

    const requestState = generation.current
    const currentGeneration = ++requestState.value

    async function load() {
      try {
        if (projectId) {
          const requiredPages = loadedProjectPages.current.filterKey === filterKey
            ? loadedProjectPages.current.pages : 1
          let collected: Task[] = []
          let statusOptions: ProjectStatusOption[] = []
          let cursor: string | undefined
          let next: string | null = null
          let pages = 0

          do {
            const data = await fetchProjectTasks(projectId, {
              ...filters,
              limit: 50,
              cursor,
              view: view === "story" ? "story" : undefined,
            })
            if (!active || requestState.value !== currentGeneration) return
            collected = [...collected, ...data.tasks.filter((task) => !collected.some((item) => item.id === task.id))]
            statusOptions = data.status_options ?? statusOptions
            next = data.next_cursor ?? null
            cursor = next ?? undefined
            pages += 1
          } while (
            next && (pages < requiredPages || (pages < 20 && shouldLoadMoreForCreatedTask({
              createdTaskId,
              loading: false,
              loadingMore: false,
              nextCursor: next,
              taskIds: collected.map((task) => task.id),
            })))
          )

          if (createdTaskId && !collected.some((task) => task.id === createdTaskId)) {
            try {
              collected = mergeCreatedTask(collected, await fetchTask(createdTaskId), projectId)
            } catch {
              // Keep the create notice even if the row cannot be loaded into this list.
            }
          }

          if (!active || requestState.value !== currentGeneration) return
          loadedProjectPages.current = { filterKey, pages }
          setNextCursor(next)
          setLoadingMore(false)
          setMoreError(null)
          setTasks(collected)
          setFetchedStatusOptions(statusOptions)
          setError(null)
          setLoadedFilterKey(filterKey)
          return
        }

        const data = await fetchTasks(filters)
        if (!active || requestState.value !== currentGeneration) return
        let nextTasks = data
        if (
          createdTaskId &&
          shouldFetchCreatedTask({
            createdTaskId,
            loading: false,
            loadingMore: false,
            nextCursor: null,
            taskIds: nextTasks.map((task) => task.id),
          })
        ) {
          try {
            nextTasks = mergeCreatedTask(nextTasks, await fetchTask(createdTaskId))
          } catch {
            // Keep the create notice even if the row cannot be loaded into this list.
          }
        }
        if (!active || requestState.value !== currentGeneration) return
        setNextCursor(null)
        setLoadingMore(false)
        setMoreError(null)
        setTasks(nextTasks)
        setFetchedStatusOptions([])
        setError(null)
        setLoadedFilterKey(filterKey)
      } catch (fetchError: unknown) {
        if (!active || requestState.value !== currentGeneration) return
        setError(fetchError instanceof Error ? fetchError.message : "タスクを読み込めませんでした")
        setLoadedFilterKey(filterKey)
      }
    }

    void load()

    return () => {
      active = false
      if (requestState.value === currentGeneration) requestState.value++
    }
  }, [createdTaskId, filterKey, filters, projectId, view, taskListRevision])

  useEffect(() => {
    if (!projectId || !filters.status_option_id || !sharedStatusOptions || metadataLoading) return
    if (sharedStatusOptions.options.some((option) => option.id === filters.status_option_id)) return

    const params = new URLSearchParams(searchParams.toString())
    params.delete("status")
    params.delete("status_option_id")
    const query = params.toString()
    router.replace(query ? `${pathname}?${query}` : pathname)
  }, [filters.status_option_id, pathname, projectId, router, searchParams, sharedStatusOptions, metadataLoading])

  async function handleBoardTransition(taskId: string, status: TaskStatus) {
    const previous = tasks.find((task) => task.id === taskId)
    if (!previous || previous.status === status) return

    setTasks((current) =>
      current.map((task) => (task.id === taskId ? { ...task, status } : task)),
    )
    setActionError(null)

    try {
      const updated = await transitionTask(taskId, status, undefined, undefined, previous)
      setTasks((current) => current.map((task) => (task.id === taskId ? updated : task)))
    } catch (transitionError) {
      setTasks((current) => current.map((task) => (task.id === taskId ? previous : task)))
      setActionError({ filterKey, message: transitionError instanceof Error
          ? transitionError.message
          : "タスクの状態を更新できませんでした" })
    }
  }

  async function handleStatusOptionChange(taskId: string, option: ProjectStatusOption) {
    const previous = tasks.find((task) => task.id === taskId)
    if (!previous || previous.status_option?.id === option.id) return
    setTasks((current) => current.map((task) => task.id === taskId
      ? { ...task, status: option.canonical_status, status_option: option }
      : task))
    setActionError(null)
    try {
      const updated = await transitionTask(taskId, option.canonical_status, option.id, undefined, previous, option)
      setTasks((current) => current.map((task) => (task.id === taskId ? updated : task)))
    } catch (transitionError) {
      setTasks((current) => current.map((task) => (task.id === taskId ? previous : task)))
      setActionError({ filterKey, message: transitionError instanceof Error ? transitionError.message : "タスクの状態を更新できませんでした" })
    }
  }

  async function handleDelete(task: Task) {
    if (deletingTaskId) return
    const confirmed = await confirmDelete({
      title: "このタスクを削除しますか？",
      description: `「${task.title}」を削除します。関連するドキュメントは残ります。`,
    })
    if (!confirmed) return

    setDeletingTaskId(task.id)
    setActionError(null)
    try {
      await deleteTask(task.id)
      setTasks((current) => current.filter((item) => item.id !== task.id))
      if (searchParams.get("task") === task.id || createdTaskId === task.id) {
        router.replace(taskReturnHref(), { scroll: false })
      }
    } catch (deleteError) {
      setActionError({ filterKey, message: deleteError instanceof Error ? deleteError.message : "タスクを削除できませんでした" })
    } finally {
      setDeletingTaskId(null)
    }
  }

  async function loadMore() {
    if (!projectId || !nextCursor || loadingMore || loading) return
    const currentGeneration = generation.current.value
    setLoadingMore(true)
    setMoreError(null)
    try {
      const data = await fetchProjectTasks(projectId, { ...filters, limit: 50, cursor: nextCursor, view: view === "story" ? "story" : undefined })
      if (generation.current.value !== currentGeneration) return
      loadedProjectPages.current = { filterKey, pages: loadedProjectPages.current.pages + 1 }
      setTasks((current) => [...current, ...data.tasks.filter((task) => !current.some((item) => item.id === task.id))])
      setNextCursor(data.next_cursor ?? null)
    } catch (error) {
      if (generation.current.value === currentGeneration) setMoreError(error instanceof Error ? error.message : "追加のタスクを読み込めませんでした")
    } finally {
      if (generation.current.value === currentGeneration) setLoadingMore(false)
    }
  }

  useEffect(() => {
    if (!createdTaskId || loading || !tasks.some((task) => task.id === createdTaskId)) return
    document.getElementById(`task-row-${createdTaskId}`)?.scrollIntoView({ block: "nearest" })
  }, [createdTaskId, loading, tasks])

  const content = (
    <>
      <TaskAssistant projectId={projectId} />
      {projectId && (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm leading-6 text-text-secondary">
            このプロジェクトのタスクを一覧・ストーリー・ボードで確認できます。
          </p>
          <div className="flex flex-wrap items-center gap-2">
          <Link
            href={createHref}
            className="action-primary shrink-0"
          >
            <Plus aria-hidden className="h-4 w-4" />
            タスクを追加
          </Link>
          </div>
        </div>
      )}

      {(!projectId || view !== "story") && (
        <section
          aria-label="タスクの絞り込み"
          className={`${projectId ? "mt-4" : "mt-5"} grid gap-3 sm:grid-cols-2`}
        >
          <TaskFilters
            projectId={projectId}
            showStatusTabs={!projectId}
            statusSlot={
              projectId && view === "list" && statusOptions.length > 0 ? (
                <ProjectStatusFilters
                  activeOptionId={filters.status_option_id}
                  hrefFor={projectStatusHref}
                  options={statusOptions}
                />
              ) : null
            }
          />
        </section>
      )}

      {createdTaskId && (
        <div className="mt-5">
          <TaskCreatedNotice taskId={createdTaskId} taskTitle={createdTask?.title} task={createdTask} />
        </div>
      )}

      <div
        aria-live="polite"
        className="mt-6 flex flex-wrap items-center justify-between gap-2 px-1 text-sm text-text-muted"
      >
        <span>
          {loading
            ? "タスクを読み込み中"
            : projectId
              ? `${tasks.length}件のタスク${nextCursor ? "（読み込み済み）" : ""}`
              : `${tasks.length}件のタスク`}
        </span>
        {!projectId && !loading && waitingCount > 0 && (
          <span className="inline-flex items-center gap-1.5 font-medium text-status-pending">
            <CircleAlert aria-hidden className="h-4 w-4" />
            確認待ち {waitingCount}件
          </span>
        )}
      </div>

      <div className="mt-3">
        {actionError?.filterKey === filterKey && (
          <div role="alert" className="mb-3 rounded-2xl border border-status-failed/30 bg-status-failed/10 p-5 text-sm text-status-failed">
            {actionError.message}
          </div>
        )}
        {loading &&
          [0, 1, 2].map((item) => (
            <div
              className="h-40 animate-pulse rounded-2xl border border-border-default bg-card"
              key={item}
            />
          ))}

        {!loading && error && (
          <div className="rounded-2xl border border-status-failed/30 bg-status-failed/10 p-5 text-sm text-status-failed">
            {error}
          </div>
        )}

        {!loading && !error && tasks.length === 0 && (
          <div className="flex flex-col items-center gap-4 rounded-2xl border border-border-default bg-card p-8 text-center text-sm text-text-muted">
            <span>条件に合うタスクはありません</span>
            <Link
              href={createHref}
              className="action-primary"
            >
              <Plus aria-hidden className="h-4 w-4" />
              作成
            </Link>
          </div>
        )}

        {!loading && !error && tasks.length > 0 && view === "list" && !projectId && (
          <div className="space-y-3">
            {tasks.map((task) => (
              <TaskListItem
                deleting={deletingTaskId === task.id}
                editHref={taskEditHref(task.id)}
                href={taskPeekHref(task.id)}
                highlighted={task.id === createdTaskId}
                key={task.id}
                onDelete={handleDelete}
                showProject
                task={task}
              />
            ))}
          </div>
        )}

        {!loading && !error && tasks.length > 0 && view === "story" && projectId && (
          <ProjectStoryTimeline
            deletingTaskId={deletingTaskId}
            editHref={taskEditHref}
            groups={storyGroups}
            highlightedTaskId={createdTaskId}
            onDelete={handleDelete}
            taskHref={taskPeekHref}
          />
        )}

        {!loading && !error && tasks.length > 0 && view === "list" && projectId && (
          <ProjectTaskTable
            deletingTaskId={deletingTaskId}
            editHref={taskEditHref}
            highlightedTaskId={createdTaskId}
            onDelete={handleDelete}
            onStatusChange={handleStatusOptionChange}
            statusOptions={statusOptions}
            taskHref={taskPeekHref}
            tasks={displayTasks}
          />
        )}

        {view === "timeline" && (
          <TaskTimeline tasks={loading || error ? [] : tasks} taskHref={taskPeekHref} highlightedId={createdTaskId} />
        )}

        {!loading && !error && tasks.length > 0 && view === "board" && !projectId && (
          <WorkBoardSurface
            onTransition={handleBoardTransition}
            taskHref={(task) => taskPeekHref(task.id)}
            tasks={tasks}
          />
        )}
      </div>

      {!loading && !error && nextCursor && (
        <div className="mt-4">
          {moreError && <p role="alert" className="mb-2 text-sm text-status-failed">{moreError}</p>}
          <button aria-busy={loadingMore} type="button" disabled={loadingMore} onClick={() => void loadMore()} className="action-secondary">
            <ActionLabel busy={loadingMore} pendingText="読み込み中…">さらに読み込む</ActionLabel>
          </button>
        </div>
      )}
    </>
  )

  if (projectId) return content

  return (
    <div className="mx-auto w-full max-w-[1120px] px-4 py-5 sm:px-6 md:px-8 md:py-8">
      <header className="flex flex-col gap-5 border-b border-border-default pb-6 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-xs font-semibold text-text-muted">
            <ListChecks aria-hidden className="h-4 w-4 text-brand" />
            タスク一覧
          </div>
          <h1 className="mt-3 text-3xl font-semibold tracking-tight text-text-primary md:text-4xl">
            タスク
          </h1>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-text-secondary md:text-base">
            {view === "timeline" ? "タスクを開くと期限を変更できます。" : "プロジェクトをまたいで、いま手元のタスクを一覧で確認します。"}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 sm:shrink-0 sm:flex-nowrap">
          <WorkViewToggle
            boardHref={viewHref("board")}
            label="すべてのタスクの表示形式"
            listHref={viewHref("list")}
            timelineHref={viewHref("timeline")}
            view={view}
          />
          <Link
            href={createHref}
            className="action-primary shrink-0 sm:min-w-24"
          >
            <Plus aria-hidden className="h-4 w-4" />
            作成
          </Link>
        </div>
      </header>

      {content}
    </div>
  )
}

function ProjectTaskTable({
  deletingTaskId,
  editHref,
  highlightedTaskId,
  onDelete,
  onStatusChange,
  statusOptions,
  taskHref,
  tasks,
}: {
  deletingTaskId: string | null
  editHref: (taskId: string) => string
  highlightedTaskId: string | null
  onDelete: (task: Task) => Promise<void>
  onStatusChange: (taskId: string, option: ProjectStatusOption) => Promise<void>
  statusOptions: ProjectStatusOption[]
  taskHref: (taskId: string) => string
  tasks: Task[]
}) {
  return (
    <div aria-label="プロジェクト内のタスク一覧" className="space-y-2 sm:space-y-3">
      {tasks.map((task) => (
        <TaskListItem
          deleting={deletingTaskId === task.id}
          editHref={editHref(task.id)}
          href={taskHref(task.id)}
          highlighted={task.id === highlightedTaskId}
          key={task.id}
          onDelete={onDelete}
          onStatusChange={onStatusChange}
          showProject={false}
          statusOptions={statusOptions}
          task={task}
        />
      ))}
    </div>
  )
}

function ProjectStoryTimeline({
  deletingTaskId,
  editHref,
  groups,
  highlightedTaskId,
  onDelete,
  taskHref,
}: {
  deletingTaskId: string | null
  editHref: (taskId: string) => string
  groups: { key: string; label: string; events: ProjectStoryEvent[] }[]
  highlightedTaskId: string | null
  onDelete: (task: Task) => Promise<void>
  taskHref: (taskId: string) => string
}) {
  return (
    <div aria-label="プロジェクトのタスクストーリー" className="space-y-8">
      {groups.map((group) => (
        <section key={group.key}>
          <h2 className="mb-4 text-sm font-semibold tracking-wide text-text-secondary">{group.label}</h2>
          <ol className="relative ml-3 border-l border-border-default pl-6 sm:ml-5 sm:pl-8">
            {group.events.map((event) => {
              const routine = isRoutineTransition(event)
              return (
                <li className={`relative last:pb-0 ${routine ? "pb-2" : "pb-6"}`} key={event.id}>
                  {routine ? (
                    <span className="absolute -left-[27px] top-[9px] h-[5px] w-[5px] rounded-full bg-border-default sm:-left-[35px]" aria-hidden />
                  ) : (
                    <span className="absolute -left-9 top-1.5 grid h-6 w-6 place-items-center rounded-full border border-border-default bg-card text-text-muted sm:-left-11" aria-hidden>
                      <GitCommitHorizontal className="h-3.5 w-3.5" />
                    </span>
                  )}
                  {routine ? (
                    <div className="flex min-w-0 items-baseline gap-3 py-0.5 text-xs text-text-muted">
                      <Link className={`min-w-0 flex-1 truncate font-medium underline decoration-text-muted/40 underline-offset-4 transition-colors hover:text-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 ${event.task.id === highlightedTaskId ? "text-text-primary" : "text-text-secondary"}`} href={taskHref(event.task.id)}>
                        {`${event.task.title} — ${STORY_STATUS_LABEL[event.status]}に変更`}
                      </Link>
                      <span className="shrink-0 font-mono tabular-nums" title="イベント時刻">
                        {formatEventTime(event.createdAt)}
                      </span>
                    </div>
                  ) : (
                    <div className={`flex min-w-0 items-center gap-3 border-b py-2.5 pr-1 transition-colors ${event.task.id === highlightedTaskId ? "border-brand/60 bg-brand/5" : "border-border-default hover:bg-hover/30"}`}>
                      <Link className="min-w-0 flex-1 truncate text-sm font-medium text-text-primary underline decoration-text-muted/50 underline-offset-4 hover:text-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 sm:text-base" href={taskHref(event.task.id)}>
                        {event.eventType === "created"
                          ? `${event.task.title} を作成`
                          : `${event.task.title} — ${STORY_STATUS_LABEL[event.status]}に変更`}
                      </Link>
                      <span className="shrink-0 font-mono text-xs tabular-nums text-text-muted" title="イベント時刻">
                        {formatEventTime(event.createdAt)}
                      </span>
                      <TaskActionsMenu
                        deleting={deletingTaskId === event.task.id}
                        detailHref={taskHref(event.task.id)}
                        editHref={editHref(event.task.id)}
                        onDelete={onDelete}
                        showProject={false}
                        statusOptions={[]}
                        task={event.task}
                      />
                    </div>
                  )}
                </li>
              )
            })}
          </ol>
        </section>
      ))}
    </div>
  )
}

function ProjectStatusFilters({
  activeOptionId,
  hrefFor,
  options,
}: {
  activeOptionId: string
  hrefFor: (optionId: string) => string
  options: ProjectStatusOption[]
}) {
  const router = useRouter()

  return (
    <label className="block">
      <span className="sr-only">プロジェクトのタスクのステータス</span>
      <select
        className="h-11 w-full rounded-lg border border-border-default bg-primary px-3 text-sm text-text-primary outline-none transition-colors focus:border-brand/60 focus:ring-2 focus:ring-brand/15 md:h-10"
        onChange={(event) => {
          router.push(hrefFor(event.target.value))
        }}
        value={activeOptionId}
      >
        <option value="">すべての状態</option>
        {options.map((option) => (
          <option key={option.id} value={option.id}>
            {option.name}
          </option>
        ))}
      </select>
    </label>
  )
}

function formatEventTime(iso: string) {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return "--:--"
  return new Intl.DateTimeFormat("ja-JP", { hour: "2-digit", minute: "2-digit" }).format(date)
}
