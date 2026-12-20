"use client"

import Link from "next/link"
import { useEffect, useMemo, useRef, useState, type DragEvent, type FormEvent } from "react"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { useTaskCreationKey } from "@/lib/tasks/use-task-creation-key"
import { Plus, Settings2, X } from "lucide-react"
import { fetchProjectInbox, updateProject, updateProjectBoardOrder } from "@/lib/api/projects"
import { trackProjectRevisited } from "@/lib/product-events"
import { createTask, deleteTask } from "@/lib/api/tasks"
import { useTaskListRevision } from "@/lib/tasks/use-task-list-revision"
import { useOptionalProjectDetail } from "@/components/projects/ProjectDetailProvider"
import { ProjectShell } from "@/components/projects/ProjectShell"
import { ProjectLoadError } from "@/components/projects/ProjectLoadError"
import { ProjectProgressSummary } from "@/components/projects/ProjectProgressSummary"
import { TaskCreatedNotice } from "@/components/tasks/TaskCreatedNotice"
import { RevisionCountBadge, TaskStatusBadge } from "@/components/tasks/TaskStatusBadge"
import { TaskActionsMenu } from "@/components/tasks/TaskListItem"
import { useConfirmDialog } from "@/components/common/ConfirmDialogProvider"
import type { ProjectInbox, ProjectInboxSection, ProjectInboxSectionKey } from "@/types/project"
import { TASK_CREATE_STATUS_WARNING, TaskCreateStatus, taskCreateStatusMismatch, useTaskCreateStatus, type InitialStatus } from "@/components/tasks/TaskCreateStatus"
import type { ProjectStatusOption, Task, TaskStatus } from "@/types/task"
import { projectLoadErrorMessage } from "@/lib/projects/project-error"

const EMPTY_PRODUCTION_PROGRESS = {
  drafts: 0,
  review_waiting: 0,
  ready_to_publish: 0,
  published: 0,
} as const

const SECTION_DROP_STATUS: Record<ProjectInboxSection["key"], TaskStatus> = {
  needs_judgment: "waiting_approval",
  in_motion: "in_progress",
  archived: "approved",
}

const DEFAULT_LANE_LABELS: Record<ProjectInboxSectionKey, string> = {
  needs_judgment: "要判断",
  in_motion: "進行中",
  archived: "保管済み",
}

function laneLabelsFromInbox(inbox: ProjectInbox): Record<ProjectInboxSectionKey, string> {
  return inbox.sections.reduce(
    (labels, section) => ({
      ...labels,
      [section.key]: section.label || DEFAULT_LANE_LABELS[section.key],
    }),
    { ...DEFAULT_LANE_LABELS },
  )
}

function normalizeLaneLabels(
  labels: Record<ProjectInboxSectionKey, string>,
): Record<ProjectInboxSectionKey, string> {
  return {
    needs_judgment: labels.needs_judgment.trim() || DEFAULT_LANE_LABELS.needs_judgment,
    in_motion: labels.in_motion.trim() || DEFAULT_LANE_LABELS.in_motion,
    archived: labels.archived.trim() || DEFAULT_LANE_LABELS.archived,
  }
}

export function ProjectBoardClient({ projectId }: { projectId: string }) {
  const detail = useOptionalProjectDetail()
  const pathname = usePathname()
  const router = useRouter()
  const searchParams = useSearchParams()
  const confirmDelete = useConfirmDialog()
  const createdTaskId = searchParams.get("created")
  const creationKey = useTaskCreationKey(createdTaskId)
  const taskListRevision = useTaskListRevision()
  // 読取りとボード保存で共有する世代。保存を始めたら、それ以前に始めた読取りの応答は捨てる。
  const inboxReadGeneration = useRef(0)
  const pendingBoardSaves = useRef(0)
  // 同じProjectのボードを一度でも表示できたか。再取得失敗を初回失敗と区別する。
  const loadedProjectId = useRef<string | null>(null)
  const [inbox, setInbox] = useState<ProjectInbox | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [refreshError, setRefreshError] = useState<string | null>(null)
  const [quickCreateError, setQuickCreateError] = useState<string | null>(null)
  const [boardSettingsOpen, setBoardSettingsOpen] = useState(false)
  const [boardSettingsSaving, setBoardSettingsSaving] = useState(false)
  const [boardSettingsError, setBoardSettingsError] = useState<string | null>(null)
  const [laneLabels, setLaneLabels] = useState<Record<ProjectInboxSectionKey, string>>(DEFAULT_LANE_LABELS)
  const [draftLaneLabels, setDraftLaneLabels] =
    useState<Record<ProjectInboxSectionKey, string>>(DEFAULT_LANE_LABELS)
  const [creating, setCreating] = useState(false)
  const [draggingTaskId, setDraggingTaskId] = useState<string | null>(null)
  const [deletingTaskId, setDeletingTaskId] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<{ sectionKey: string; beforeTaskId: string | null } | null>(
    null,
  )

  useEffect(() => {
    let active = true
    const currentRead = ++inboxReadGeneration.current

    fetchProjectInbox(projectId)
      .then((data) => {
        if (!active || currentRead !== inboxReadGeneration.current || pendingBoardSaves.current > 0) return
        setInbox(data)
        const labels = laneLabelsFromInbox(data)
        setLaneLabels(labels)
        setError(null)
        setRefreshError(null)
        if (loadedProjectId.current !== projectId) {
          loadedProjectId.current = projectId
          setDraftLaneLabels(labels)
          trackProjectRevisited(projectId)
        }
      })
      .catch((fetchError: unknown) => {
        if (!active || currentRead !== inboxReadGeneration.current || pendingBoardSaves.current > 0) return
        // 表示済みのボードがあれば残してエラーだけ出す。まだ一度も表示できていなければエラー画面にする。
        if (loadedProjectId.current === projectId) setRefreshError(projectLoadErrorMessage(fetchError))
        else setError(projectLoadErrorMessage(fetchError))
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => {
      active = false
    }
  }, [projectId, taskListRevision, creationKey])

  function isCurrentInboxRead(read: number) {
    return read === inboxReadGeneration.current && pendingBoardSaves.current === 0
  }

  async function refreshInboxAfterBoardSave() {
    if (pendingBoardSaves.current > 0) return
    const currentRead = ++inboxReadGeneration.current
    try {
      const data = await fetchProjectInbox(projectId)
      if (!isCurrentInboxRead(currentRead)) return
      setInbox(data)
      setRefreshError(null)
    } catch (fetchError) {
      if (isCurrentInboxRead(currentRead)) setRefreshError(projectLoadErrorMessage(fetchError))
    }
  }

  useEffect(() => {
    if (!boardSettingsOpen) return

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setDraftLaneLabels(laneLabels)
        setBoardSettingsError(null)
        setBoardSettingsOpen(false)
      }
    }

    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [boardSettingsOpen, laneLabels])

  const createdTask = useMemo(
    () =>
      createdTaskId
        ? inbox?.sections.flatMap((section) => section.tasks).find((task) => task.id === createdTaskId)
        : undefined,
    [createdTaskId, inbox],
  )

  function taskPeekHref(taskId: string) {
    const params = new URLSearchParams(searchParams.toString())
    params.set("view", "board")
    params.set("task", taskId)
    return `${pathname}?${params.toString()}`
  }

  function boardReturnHref() {
    const params = new URLSearchParams(searchParams.toString())
    params.set("view", "board")
    params.delete("task")
    params.delete("created")
    return `${pathname}?${params.toString()}`
  }

  function taskEditHref(taskId: string) {
    return `/tasks/${taskId}/edit?return_to=${encodeURIComponent(boardReturnHref())}`
  }

  async function handleOutcomeSave(outcome: string) {
    await updateProject(projectId, { outcome })
    setInbox((current) =>
      current ? { ...current, project: { ...current.project, outcome } } : current,
    )
  }

  function findTask(taskId: string): { sectionKey: string; task: Task } | null {
    if (!inbox) return null

    for (const section of inbox.sections) {
      const task = section.tasks.find((item) => item.id === taskId)
      if (task) return { sectionKey: section.key, task }
    }

    return null
  }

  async function moveTask(
    taskId: string,
    sourceSectionKey: string,
    targetSectionKey: string,
    beforeTaskId: string | null,
  ) {
    const located = findTask(taskId)
    if (!located || !inbox) return

    const sourceSection = inbox.sections.find((section) => section.key === sourceSectionKey)
    const targetSection = inbox.sections.find((section) => section.key === targetSectionKey)
    if (!sourceSection || !targetSection) return

    let targetOrder = targetSection.tasks.map((task) => task.id).filter((id) => id !== taskId)

    if (beforeTaskId && targetOrder.includes(beforeTaskId)) {
      const index = targetOrder.indexOf(beforeTaskId)
      targetOrder = [...targetOrder.slice(0, index), taskId, ...targetOrder.slice(index)]
    } else {
      targetOrder = [...targetOrder, taskId]
    }

    const nextStatus =
      sourceSectionKey === targetSectionKey
        ? located.task.status
        : SECTION_DROP_STATUS[targetSectionKey as ProjectInboxSection["key"]]

    const optimisticTask = { ...located.task, status: nextStatus }

    // 保存前に始まった再取得が、保存後に届いて移動を巻き戻さないようにする。
    inboxReadGeneration.current++
    pendingBoardSaves.current++

    setInbox((current) => {
      if (!current) return current

      return {
        ...current,
        sections: current.sections.map((section) => {
          if (section.key === sourceSectionKey && sourceSectionKey !== targetSectionKey) {
            return { ...section, tasks: section.tasks.filter((task) => task.id !== taskId) }
          }
          if (section.key === targetSectionKey) {
            const without = section.tasks.filter((task) => task.id !== taskId)
            const tasksById = new Map([...without, optimisticTask].map((task) => [task.id, task]))
            return {
              ...section,
              tasks: targetOrder
                .map((id) => tasksById.get(id))
                .filter((task): task is Task => Boolean(task)),
            }
          }
          return section
        }),
      }
    })

    try {
      const updated = await updateProjectBoardOrder(projectId, {
        moved_task_id: taskId,
        target_section_key: targetSectionKey,
        task_ids: targetOrder,
      })
      setInbox((current) => {
        if (!current) return current

        return {
          ...current,
          sections: current.sections.map((section) => ({
            ...section,
            tasks: section.tasks.map((task) => (task.id === taskId ? updated : task)),
          })),
        }
      })
    } catch (transitionError) {
      setError(
        transitionError instanceof Error ? transitionError.message : "並び替えを保存できませんでした",
      )
    } finally {
      pendingBoardSaves.current--
    }
    // 保存の成否にかかわらず、保存後のサーバー状態（レーン・順序）に合わせる。
    await refreshInboxAfterBoardSave()
    detail?.retry()
  }

  async function handleQuickCreate(title: string, initialStatus: InitialStatus): Promise<Task | null> {
    const nextTitle = title.trim()
    if (!nextTitle) return null

    setCreating(true)
    setQuickCreateError(null)

    try {
      const task = await createTask({
        ...initialStatus,
        title: nextTitle,
        source_memo_text: nextTitle,
        delegation_type: "other",
        time_budget_minutes: 30,
        project_id: projectId,
      })

      const lane = task.status === "approved" ? "archived"
        : task.status === "waiting_approval" || task.status === "revising" ? "needs_judgment" : "in_motion"
      setInbox((current) => {
        if (!current || current.sections.some(section => section.tasks.some(item => item.id === task.id))) return current

        return {
          ...current,
          sections: current.sections.map((section) =>
            section.key === lane
              ? { ...section, tasks: [task, ...section.tasks] }
              : section,
          ),
        }
      })
      return task
    } catch (createError) {
      setQuickCreateError(createError instanceof Error ? createError.message : "カードを追加できませんでした")
      return null
    } finally {
      setCreating(false)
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
    setError(null)
    try {
      await deleteTask(task.id)
      setInbox((current) => current
        ? {
            ...current,
            sections: current.sections.map((section) => ({
              ...section,
              tasks: section.tasks.filter((item) => item.id !== task.id),
            })),
          }
        : current)
      if (searchParams.get("task") === task.id || createdTaskId === task.id) {
        router.replace(boardReturnHref(), { scroll: false })
      }
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : "タスクを削除できませんでした")
    } finally {
      setDeletingTaskId(null)
    }
  }

  function handleDrop(event: DragEvent<HTMLElement>, targetSectionKey: string, beforeTaskId: string | null) {
    event.preventDefault()
    if (!draggingTaskId) return

    const located = findTask(draggingTaskId)
    if (!located) return

    void moveTask(draggingTaskId, located.sectionKey, targetSectionKey, beforeTaskId)
    setDraggingTaskId(null)
    setDropTarget(null)
  }

  async function handleBoardSettingsSave() {
    const nextLabels = normalizeLaneLabels(draftLaneLabels)

    setBoardSettingsSaving(true)
    setBoardSettingsError(null)

    try {
      const updated = await updateProject(projectId, {
        board_settings: { lane_labels: nextLabels },
      })
      setLaneLabels(nextLabels)
      setDraftLaneLabels(nextLabels)
      setInbox((current) =>
        current
          ? {
              ...current,
              project: {
                ...current.project,
                board_settings: updated.board_settings,
              },
            }
          : current,
      )
      setBoardSettingsOpen(false)
    } catch (settingsError) {
      setBoardSettingsError(
        settingsError instanceof Error ? settingsError.message : "レーン名を保存できませんでした",
      )
    } finally {
      setBoardSettingsSaving(false)
    }
  }

  if (loading) {
    return (
      <div className="mx-auto w-full max-w-[1120px] px-5 py-6 md:px-8">
        <div className="grid gap-3 md:grid-cols-3">
          {[0, 1, 2].map((item) => (
            <div className="h-56 animate-pulse rounded-lg border border-border-default bg-card" key={item} />
          ))}
        </div>
      </div>
    )
  }

  if (error || !inbox) {
    return <ProjectLoadError message={error ?? "プロジェクトを読み込めませんでした"} />
  }

  return (
    <ProjectShell
      activeView="board"
      onOutcomeSave={handleOutcomeSave}
      outcome={inbox.project.outcome}
      projectId={projectId}
      projectName={inbox.project.name}
      statusOptions={inbox.project.status_options}
      canManageInvite={inbox.project.can_manage_invite}
    >
      {createdTaskId && (
        <div className="mb-6">
          <TaskCreatedNotice taskId={createdTaskId} taskTitle={createdTask?.title} task={createdTask} />
        </div>
      )}

      {refreshError && (
        <div role="alert" className="mb-4 rounded-md border border-status-failed/30 bg-status-failed/10 p-3 text-sm text-status-failed">
          {refreshError}
        </div>
      )}

      <ProjectProgressSummary
        key={projectId}
        production={inbox.progress?.production ?? EMPTY_PRODUCTION_PROGRESS}
        projectId={projectId}
        taskStatuses={inbox.sections.flatMap((section) => section.tasks.map((task) => task.status))}
      />

      <div className="mb-4 flex items-center justify-end">
        <button
          aria-expanded={boardSettingsOpen}
          className="inline-flex h-11 items-center gap-2 rounded-md px-2.5 md:h-8 text-xs font-medium text-text-secondary transition-colors hover:bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
          onClick={() => {
            setBoardSettingsError(null)
            setBoardSettingsOpen((open) => !open)
          }}
          type="button"
        >
          <Settings2 aria-hidden className="h-3.5 w-3.5" />
          レーン名
        </button>
      </div>

      <div className="grid gap-3 md:grid-cols-3">
        {inbox.sections.map((section) => {
          const isDropLane = dropTarget?.sectionKey === section.key

          return (
            <section
              className={`flex min-h-[420px] flex-col rounded-lg border bg-secondary/60 transition-colors ${
                isDropLane ? "border-brand/50 ring-2 ring-brand/20" : "border-border-default"
              }`}
              key={section.key}
              onDragLeave={() => {
                setDropTarget((current) =>
                  current?.sectionKey === section.key ? null : current,
                )
              }}
              onDragOver={(event) => {
                event.preventDefault()
                setDropTarget({ sectionKey: section.key, beforeTaskId: null })
              }}
              onDrop={(event) =>
                handleDrop(
                  event,
                  section.key,
                  dropTarget?.sectionKey === section.key ? dropTarget.beforeTaskId : null,
                )
              }
            >
              <header className="border-b border-border-default px-3 py-3">
                <h2 className="text-sm font-semibold text-text-primary">
                  {laneLabels[section.key]}
                  <span className="ml-2 text-text-muted tabular-nums">· {section.tasks.length}</span>
                </h2>
              </header>
              <div className="flex flex-1 flex-col gap-2 p-2">
                {section.tasks.length === 0 && (
                  <div className="flex min-h-24 items-center justify-center rounded-md border border-dashed border-border-default px-3 text-center text-xs text-text-muted">
                    ここにドロップ
                  </div>
                )}
                {section.tasks.map((task) => (
                  <BoardCard
                    deleting={deletingTaskId === task.id}
                    dragging={draggingTaskId === task.id}
                    dropBefore={dropTarget?.sectionKey === section.key && dropTarget.beforeTaskId === task.id}
                    highlighted={task.id === createdTaskId}
                    key={task.id}
                    editHref={taskEditHref(task.id)}
                    onDelete={handleDelete}
                    onDragOver={(event) => {
                      event.preventDefault()
                      event.stopPropagation()
                      setDropTarget({ sectionKey: section.key, beforeTaskId: task.id })
                    }}
                    onDragStart={() => setDraggingTaskId(task.id)}
                    onDragEnd={() => {
                      setDraggingTaskId(null)
                      setDropTarget(null)
                    }}
                    task={task}
                    taskHref={taskPeekHref(task.id)}
                  />
                ))}
                {section.key === "in_motion" && (
                  <BoardQuickCreate
                    key={projectId}
                    statusOptions={inbox.project.status_options}
                    disabled={creating}
                    error={quickCreateError}
                    onCreate={handleQuickCreate}
                  />
                )}
              </div>
            </section>
          )
        })}
      </div>

      {boardSettingsOpen && (
        <div
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-start justify-end bg-primary/30 px-5 py-4 md:py-24"
          role="dialog"
        >
          <div className="w-full max-w-sm">
            <section className="flex max-h-[calc(100dvh-2rem)] flex-col overflow-hidden rounded-lg border border-border-default bg-card shadow-2xl shadow-black/30 md:max-h-[calc(100dvh-12rem)]">
              <header className="flex h-12 items-center justify-between border-b border-border-default px-3">
                <div className="min-w-0">
                  <h2 className="truncate text-sm font-semibold text-text-primary">レーン名</h2>
                </div>
                <button
                  aria-label="閉じる"
                  className="grid h-11 w-11 shrink-0 place-items-center rounded-md text-text-muted md:h-8 md:w-8 transition-colors hover:bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
                  onClick={() => {
                    setDraftLaneLabels(laneLabels)
                    setBoardSettingsError(null)
                    setBoardSettingsOpen(false)
                  }}
                  type="button"
                >
                  <X aria-hidden className="h-4 w-4" />
                </button>
              </header>

              <div className="grid min-h-0 flex-1 gap-2 overflow-y-auto p-3">
                {inbox.sections.map((section) => (
                  <label
                    className="grid gap-1.5 rounded-md border border-border-default bg-primary p-2.5"
                    key={section.key}
                  >
                    <span className="text-xs font-medium text-text-muted">{DEFAULT_LANE_LABELS[section.key]}</span>
                    <input
                      className="h-11 rounded-md border border-border-default bg-card px-3 md:h-9 text-base text-text-primary outline-none transition-colors placeholder:text-text-muted focus:border-brand/60 sm:text-sm"
                      maxLength={24}
                      onChange={(event) =>
                        setDraftLaneLabels((current) => ({
                          ...current,
                          [section.key]: event.target.value,
                        }))
                      }
                      value={draftLaneLabels[section.key]}
                    />
                  </label>
                ))}
              </div>

              <footer className="flex items-center justify-between gap-3 border-t border-border-default px-4 py-3">
                <div className="min-w-0">
                  {boardSettingsError && <p className="truncate text-xs text-status-failed">{boardSettingsError}</p>}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <button
                    className="inline-flex h-11 items-center justify-center rounded-md px-3 md:h-9 text-sm font-medium text-text-secondary transition-colors hover:bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
                    onClick={() => {
                      setDraftLaneLabels(laneLabels)
                      setBoardSettingsError(null)
                      setBoardSettingsOpen(false)
                    }}
                    type="button"
                  >
                    閉じる
                  </button>
                  <button
                    className="inline-flex h-11 items-center justify-center rounded-md bg-sidebar-active px-3 md:h-9 text-sm font-semibold text-text-primary transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 disabled:cursor-not-allowed disabled:opacity-60"
                    disabled={boardSettingsSaving}
                    onClick={() => void handleBoardSettingsSave()}
                    type="button"
                  >
                    保存
                  </button>
                </div>
              </footer>
            </section>
          </div>
        </div>
      )}

    </ProjectShell>
  )
}

function BoardQuickCreate({
  statusOptions,
  disabled,
  error,
  onCreate,
}: {
  disabled: boolean
  error: string | null
  statusOptions: ProjectStatusOption[]
  onCreate: (title: string, initialStatus: InitialStatus) => Promise<Task | null>
}) {
  const [title, setTitle] = useState("")
  const [mismatchedTaskId, setMismatchedTaskId] = useState<string | null>(null)
  const { fields, valid, selectProps, setStatusValue } = useTaskCreateStatus(statusOptions)

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const nextTitle = title.trim()
    if (!nextTitle || disabled || !valid) return

    setMismatchedTaskId(null)
    const saved = await onCreate(nextTitle, fields)
    if (saved) {
      if (taskCreateStatusMismatch(fields, saved)) setMismatchedTaskId(saved.id)
      setStatusValue("")
      setTitle("")
    }
  }

  return (
    <form className="mt-1 rounded-md border border-border-default bg-card p-2" onSubmit={handleSubmit}>
      <label className="block">
        <span className="sr-only">カードを追加</span>
        <textarea
          className="min-h-16 w-full resize-none bg-transparent text-base leading-6 text-text-primary outline-none placeholder:text-text-muted sm:text-sm sm:leading-5"
          disabled={disabled}
          onChange={(event) => setTitle(event.target.value)}
          placeholder="内容を書く"
          rows={3}
          value={title}
        />
      </label>
      <TaskCreateStatus {...selectProps} disabled={disabled} />
      {mismatchedTaskId && (
        <p role="alert" className="mt-2 text-sm text-text-primary">
          タスクを追加しました。{TASK_CREATE_STATUS_WARNING}
          <Link className="block py-2 text-brand underline" href={`/tasks/${mismatchedTaskId}`}>詳細を開く</Link>
        </p>
      )}
      {error && <p className="mt-2 text-xs text-status-failed">{error}</p>}
      <button
        className="mt-2 inline-flex h-11 w-full items-center justify-center gap-2 rounded-md bg-sidebar-active px-3 md:h-9 text-sm font-semibold text-text-primary transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 disabled:cursor-not-allowed disabled:opacity-60"
        disabled={disabled || !valid || title.trim().length === 0}
        type="submit"
      >
        <Plus aria-hidden className="h-4 w-4" />
        追加
      </button>
    </form>
  )
}

function BoardCard({
  deleting,
  dragging,
  dropBefore,
  editHref,
  highlighted = false,
  onDelete,
  onDragEnd,
  onDragOver,
  onDragStart,
  task,
  taskHref,
}: {
  deleting: boolean
  dragging: boolean
  dropBefore: boolean
  editHref: string
  highlighted?: boolean
  onDelete: (task: Task) => Promise<void>
  onDragEnd: () => void
  onDragOver: (event: DragEvent<HTMLElement>) => void
  onDragStart: () => void
  task: Task
  taskHref: string
}) {
  return (
    <article
      className={`cursor-grab rounded-md border bg-card p-3 transition-colors active:cursor-grabbing ${
        dragging ? "opacity-45" : ""
      } ${
        dropBefore || highlighted
          ? "border-brand/60 ring-2 ring-brand/20"
          : "border-border-default hover:border-brand/40 hover:bg-hover/40"
      }`}
      draggable
      id={`task-row-${task.id}`}
      onDragEnd={onDragEnd}
      onDragOver={onDragOver}
      onDragStart={onDragStart}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex flex-wrap gap-1.5">
          <TaskStatusBadge option={task.status_option} status={task.status} />
          <RevisionCountBadge count={task.revision_count} />
        </div>
        <div onClick={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()}>
          <TaskActionsMenu
            deleting={deleting}
            detailHref={taskHref}
            editHref={editHref}
            onDelete={onDelete}
            showProject={false}
            statusOptions={[]}
            task={task}
          />
        </div>
      </div>
      <Link
        className="mt-2 line-clamp-2 block text-sm font-semibold leading-5 text-text-primary transition-colors hover:text-brand"
        data-task-peek-trigger={task.id}
        href={taskHref}
        onClick={(event) => event.stopPropagation()}
      >
        {task.title}
      </Link>
      {task.labels.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1">
          {task.labels.slice(0, 3).map((label) => (
            <span
              className="inline-flex h-5 items-center rounded border border-border-default bg-primary px-1.5 text-[11px] font-medium text-text-muted"
              key={label}
            >
              {label}
            </span>
          ))}
        </div>
      )}
    </article>
  )
}
