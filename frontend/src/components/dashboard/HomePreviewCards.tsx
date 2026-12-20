"use client"

import Link from "next/link"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { ArrowRight, Folder, Hash, MoreHorizontal, Play, TimerReset, X } from "lucide-react"
import { FocusTimerDialog } from "@/components/focus/FocusTimerDialog"
import { TaskDetailClient } from "@/components/tasks/TaskDetailClient"
import { TaskDetailDialog } from "@/components/tasks/TaskDetailDialog"
import { fetchFocusState } from "@/lib/api/focus"
import { fetchProjects } from "@/lib/api/projects"
import { fetchTasks, PREVIEW_TASK_LIMIT } from "@/lib/api/tasks"
import { userFacingApiError } from "@/lib/api/client"
import {
  PROJECT_TASK_LIMIT,
  WEEK_TASK_LIMIT,
  isIncompleteTask,
  rankTodayTasks,
  rankWeekTasks,
  todayTaskHints,
  weekTaskHints,
} from "@/lib/home/today-tasks"
import { useDialogChrome } from "@/lib/home/dialog-chrome"
import { HOME_VIEW_CATALOG, type HomeView, type HomeViewType, type TaskPeriod } from "@/lib/home/views"
import type { DashboardProject } from "@/types/dashboard"
import type { Project } from "@/types/project"
import type { FocusState } from "@/types/focus"
import type { Task } from "@/types/task"

export function HomeViewBody({
  onPatchView,
  projects,
  view,
}: {
  onPatchView: (view: HomeView) => void
  projects: DashboardProject[]
  view: HomeView
}) {
  return (
    <div className="space-y-4">
      {view.previews.map((type) => (
        <HomePreviewBlock
          key={type}
          onPatchView={onPatchView}
          projects={projects}
          type={type}
          view={view}
        />
      ))}
    </div>
  )
}

function HomePreviewBlock({
  onPatchView,
  projects,
  type,
  view,
}: {
  onPatchView: (view: HomeView) => void
  projects: DashboardProject[]
  type: HomeViewType
  view: HomeView
}) {
  if (type === "today") {
    return <TodayTasksPreview onPatchView={onPatchView} view={view} />
  }
  if (type === "focus") return <FocusPreview />
  if (type === "project") return <ProjectPreview onPatchView={onPatchView} projects={projects} view={view} />
  if (type === "channel") return <ChannelPreview />
  return <LearnPreview />
}

function TodayTasksPreview({
  onPatchView,
  view,
}: {
  onPatchView: (view: HomeView) => void
  view: HomeView
}) {
  const [tasks, setTasks] = useState<Task[]>([])
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [openTaskId, setOpenTaskId] = useState<string | null>(null)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [pickerTasks, setPickerTasks] = useState<Task[]>([])
  const [pickerLoading, setPickerLoading] = useState(false)
  const [pickerError, setPickerError] = useState<string | null>(null)
  const [periodMenuOpen, setPeriodMenuOpen] = useState(false)
  const period = view.taskPeriod

  const loadTasks = useCallback(() => {
    return fetchTasks({
      incomplete: true,
      limit: PREVIEW_TASK_LIMIT,
      preview: "home",
      preview_period: period,
      preview_sources: view.todaySources,
      selected_task_ids: view.chosenTaskIds,
    })
      .then((data) => {
        setTasks(data)
        setError(null)
      })
      .catch((reason: unknown) => {
        setError(userFacingApiError(reason, "作業を読み込めませんでした"))
      })
      .finally(() => {
        setLoaded(true)
      })
  }, [period, view.chosenTaskIds, view.todaySources])

  const loadPickerTasks = useCallback(() => {
    setPickerLoading(true)
    setPickerError(null)
    return fetchTasks({ incomplete: true })
      .then((data) => {
        setPickerTasks(data)
      })
      .catch((reason: unknown) => {
        setPickerError(userFacingApiError(reason, "選択できるタスクを読み込めませんでした"))
      })
      .finally(() => {
        setPickerLoading(false)
      })
  }, [])

  useEffect(() => {
    void loadTasks()
  }, [loadTasks])

  const closeTask = useCallback(() => {
    setOpenTaskId(null)
    void loadTasks()
  }, [loadTasks])

  function setPeriod(next: TaskPeriod) {
    onPatchView({ ...view, taskPeriod: next })
    setPeriodMenuOpen(false)
  }

  function openPicker() {
    setPickerOpen(true)
    void loadPickerTasks()
  }

  const ranked = useMemo(
    () =>
      period === "week"
        ? rankWeekTasks(tasks)
        : rankTodayTasks(tasks, view.todaySources, view.chosenTaskIds),
    [period, tasks, view.chosenTaskIds, view.todaySources],
  )
  const limit = period === "week" ? WEEK_TASK_LIMIT : view.todayLimit
  const visible = ranked.slice(0, limit)
  const hasMore = ranked.length > visible.length
  useEffect(() => {
    if (!periodMenuOpen) return

    function onPointerDown(event: MouseEvent) {
      const target = event.target
      if (target instanceof Element && target.closest("[data-home-period-menu]")) return
      setPeriodMenuOpen(false)
    }

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setPeriodMenuOpen(false)
    }

    document.addEventListener("mousedown", onPointerDown)
    window.addEventListener("keydown", onKeyDown)
    return () => {
      document.removeEventListener("mousedown", onPointerDown)
      window.removeEventListener("keydown", onKeyDown)
    }
  }, [periodMenuOpen])

  return (
    <section className="rounded-xl border border-border-default bg-card p-4 shadow-sm sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-text-muted">
            {period === "week" ? "WEEK" : "TODAY"}
          </p>
          <h2 className="mt-1.5 text-[15px] font-semibold text-text-primary">
            {period === "week" ? "今週のタスク" : "今日やるべきタスク"}
          </h2>
          <p className="mt-1 text-xs text-text-muted">
            {period === "week" ? "プロジェクト横断で、曜日と目安時間を確認します。" : "次の行動を、一つずつ。"}
          </p>
        </div>
        <div className="relative" data-home-period-menu>
          <button
            aria-label="タスクの表示期間を切り替える"
            className="grid h-11 w-11 md:h-9 md:w-9 place-items-center rounded-lg text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
            onClick={() => setPeriodMenuOpen((current) => !current)}
            type="button"
          >
            <MoreHorizontal className="h-4 w-4" />
          </button>
          {periodMenuOpen && (
            <div className="absolute right-0 z-20 mt-1 w-44 rounded-lg border border-border-default bg-card p-1 shadow-lg">
              <button
                className={`flex h-11 w-full md:h-10 items-center rounded-md px-3 text-left text-sm ${
                  period === "today" ? "bg-brand-muted text-text-primary" : "text-text-secondary hover:bg-hover"
                }`}
                onClick={() => setPeriod("today")}
                type="button"
              >
                今日のタスク
              </button>
              <button
                className={`flex h-11 w-full md:h-10 items-center rounded-md px-3 text-left text-sm ${
                  period === "week" ? "bg-brand-muted text-text-primary" : "text-text-secondary hover:bg-hover"
                }`}
                onClick={() => setPeriod("week")}
                type="button"
              >
                今週のタスク
              </button>
            </div>
          )}
        </div>
      </div>

      {!loaded ? (
        <p className="mt-4 text-sm text-text-muted">タスクを読み込み中…</p>
      ) : error ? (
        <p className="mt-4 text-sm text-status-failed">{error}</p>
      ) : visible.length === 0 ? (
        <div className="mt-6 text-center">
          <p className="text-sm font-semibold text-text-primary">
            {period === "week" ? "今週のタスクはまだありません" : "今日のタスクはまだありません"}
          </p>
          <p className="mt-2 text-xs leading-5 text-text-muted">
            {period === "week"
              ? `予定日が今週のタスクがあると、ここに最大${WEEK_TASK_LIMIT}件表示されます。`
              : `プロジェクトのタスクを選ぶと、ここに最大${view.todayLimit}件表示されます。`}
          </p>
          {period === "today" && (
            <button
              className="mt-5 inline-flex h-11 items-center justify-center rounded-xl bg-brand px-5 text-sm font-semibold text-brand-foreground transition-colors hover:bg-brand-hover"
              onClick={openPicker}
              type="button"
            >
              今日のタスクを選ぶ
            </button>
          )}
          <div className="mt-4">
            <Link
              className="inline-flex items-center gap-1 text-xs font-semibold text-text-secondary hover:text-text-primary"
              href="/projects"
            >
              プロジェクトでタスクをつくる
              <ArrowRight aria-hidden className="h-3.5 w-3.5" />
            </Link>
          </div>
        </div>
      ) : (
        <>
          <p className="mt-4 text-xs text-text-muted">{visible.length}件</p>
          <ul className="mt-2 space-y-2">
            {visible.map((task) => (
              <li key={task.id}>
                <HomeTaskRow
                  hints={period === "week" ? weekTaskHints(task) : todayTaskHints(task)}
                  showProjectName
                  task={task}
                  onOpen={() => setOpenTaskId(task.id)}
                />
              </li>
            ))}
          </ul>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
            {period === "today" && (
              <button
                className="inline-flex min-h-11 min-w-11 items-center justify-center text-xs font-semibold text-text-secondary hover:text-text-primary md:min-h-0 md:min-w-0"
                onClick={openPicker}
                type="button"
              >
                今日のタスクを選ぶ
              </button>
            )}
            {hasMore && (
              <Link
                className="inline-flex items-center gap-1 text-xs font-semibold text-text-secondary hover:text-text-primary"
                href="/tasks"
              >
                すべてのタスクを見る
                <ArrowRight aria-hidden className="h-3.5 w-3.5" />
              </Link>
            )}
          </div>
        </>
      )}

      {openTaskId && (
        <TaskDetailDialog appearance="task" onClose={closeTask} presentation="modal" size="wide" title="タスク詳細">
          <TaskDetailClient onClose={closeTask} presentation="popup" taskId={openTaskId} />
        </TaskDetailDialog>
      )}

      {pickerOpen && (
        <TodayTaskPicker
          error={pickerError}
          limit={view.todayLimit}
          loading={pickerLoading}
          selectedIds={view.chosenTaskIds}
          tasks={pickerTasks}
          onClose={() => setPickerOpen(false)}
          onRetry={() => void loadPickerTasks()}
          onSave={(chosenTaskIds) => {
            onPatchView({ ...view, chosenTaskIds, taskPeriod: "today" })
            setPickerOpen(false)
          }}
        />
      )}
    </section>
  )
}

function HomeTaskRow({
  hints,
  onOpen,
  showProjectName = false,
  task,
}: {
  hints: string[]
  onOpen: () => void
  showProjectName?: boolean
  task: Task
}) {
  return (
    <button
      className="flex min-h-16 w-full items-center gap-3 rounded-xl border border-border-default bg-primary px-3 py-3 text-left outline-none transition-colors hover:bg-hover focus-visible:ring-2 focus-visible:ring-brand/40"
      onClick={onOpen}
      type="button"
    >
      <span className="min-w-0 flex-1">
        {showProjectName && task.project_name && (
          <span className="block truncate text-xs font-semibold text-brand">{task.project_name}</span>
        )}
        <span className="mt-0.5 block truncate text-sm font-semibold text-text-primary">{task.title}</span>
        <span className="mt-1 block truncate text-xs text-text-muted">{hints.join(" · ") || "タスクを開く"}</span>
      </span>
      <ArrowRight aria-hidden className="h-4 w-4 shrink-0 text-text-muted" />
    </button>
  )
}

function TodayTaskPicker({
  error,
  limit,
  loading,
  onClose,
  onRetry,
  onSave,
  selectedIds,
  tasks,
}: {
  error: string | null
  limit: number
  loading: boolean
  onClose: () => void
  onRetry: () => void
  onSave: (ids: string[]) => void
  selectedIds: string[]
  tasks: Task[]
}) {
  const [draft, setDraft] = useState<string[]>(selectedIds)
  const dialogRef = useRef<HTMLDivElement>(null)
  useDialogChrome(dialogRef, onClose)

  function toggle(taskId: string) {
    setDraft((current) => {
      if (current.includes(taskId)) return current.filter((id) => id !== taskId)
      if (current.length >= limit) return current
      return [...current, taskId]
    })
  }

  return (
    <div className="fixed inset-0 z-[70] bg-black/40" onClick={onClose} role="presentation">
      <div
        aria-labelledby="today-task-picker-title"
        aria-modal="true"
        className="absolute inset-x-0 bottom-0 mx-auto w-full max-w-lg rounded-t-2xl border border-border-default bg-card shadow-2xl"
        onClick={(event) => event.stopPropagation()}
        ref={dialogRef}
        role="dialog"
      >
        <div className="flex items-start justify-between gap-3 border-b border-border-default px-5 py-4">
          <div>
            <p className="text-xs text-text-muted">
              {draft.length}/{limit}件
            </p>
            <h2 className="mt-1 text-lg font-semibold text-text-primary" id="today-task-picker-title">
              今日に取り組むタスク
            </h2>
            <p className="mt-1 text-xs leading-5 text-text-muted">最大{limit}件まで選べます。</p>
          </div>
          <button
            aria-label="閉じる"
            className="grid h-11 w-11 md:h-9 md:w-9 place-items-center rounded-lg text-text-muted hover:bg-hover hover:text-text-primary"
            onClick={onClose}
            type="button"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="max-h-[50vh] overflow-y-auto px-5 py-3">
          {loading ? (
            <div aria-label="タスクを読み込み中" className="space-y-2 py-3" role="status">
              {[0, 1, 2].map((item) => <div className="h-14 animate-pulse rounded-lg bg-primary" key={item} />)}
            </div>
          ) : error ? (
            <div className="py-8 text-center" role="alert">
              <p className="text-sm text-status-failed">{error}</p>
              <button className="mt-4 inline-flex min-h-11 min-w-11 items-center justify-center text-sm font-semibold text-brand hover:text-brand-hover md:min-h-0 md:min-w-0" onClick={onRetry} type="button">
                再試行
              </button>
            </div>
          ) : tasks.length === 0 ? (
            <p className="py-8 text-center text-sm text-text-secondary">選べるタスクがありません。</p>
          ) : (
            <ul className="divide-y divide-border-default">
              {tasks.map((task) => {
                const checked = draft.includes(task.id)

                return (
                  <li key={task.id}>
                    <button
                      className="flex min-h-14 w-full items-center gap-3 py-3 text-left"
                      onClick={() => toggle(task.id)}
                      type="button"
                    >
                      <span
                        aria-hidden
                        className={`grid h-5 w-5 place-items-center rounded-full border ${
                          checked ? "border-brand bg-brand text-brand-foreground" : "border-border-default"
                        }`}
                      >
                        {checked ? "✓" : ""}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-semibold text-text-primary">{task.title}</span>
                        <span className="mt-0.5 block truncate text-xs text-text-muted">
                          {task.project_name ?? "プロジェクト未設定"}
                        </span>
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
        <div className="border-t border-border-default px-5 py-4">
          <button
            className="inline-flex h-12 w-full items-center justify-center rounded-2xl bg-brand text-sm font-semibold text-brand-foreground hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-60"
            disabled={loading || Boolean(error)}
            onClick={() => onSave(draft)}
            type="button"
          >
            {draft.length === 0 ? "今日の選択を外す" : `${draft.length}件を今日に表示`}
          </button>
        </div>
      </div>
    </div>
  )
}

function FocusPreview() {
  const [focusState, setFocusState] = useState<FocusState | null>(null)
  const [showTimer, setShowTimer] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const session = focusState?.active_session ?? null
  const todayMinutes = Math.floor((focusState?.summary?.today_seconds ?? 0) / 60)

  useEffect(() => {
    let active = true

    fetchFocusState(undefined, { includeSummary: true })
      .then((state) => {
        if (!active) return
        setFocusState(state)
        setError(null)
      })
      .catch((reason: unknown) => {
        console.error("[home] failed to load focus", reason)
        if (active) setError("集中の状態を読み込めませんでした")
      })

    return () => {
      active = false
    }
  }, [])

  return (
    <>
      <section className="rounded-xl border border-border-default bg-card p-4 shadow-sm sm:p-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-text-muted">
              FOCUS
            </p>
            <h2 className="mt-1.5 text-[15px] font-semibold text-text-primary">
              {HOME_VIEW_CATALOG.focus.title}
            </h2>
          </div>
          <button
            className="inline-flex h-11 shrink-0 md:h-9 items-center gap-1.5 rounded-lg bg-brand px-3 text-xs font-semibold text-brand-foreground transition-colors hover:bg-brand-hover"
            onClick={() => setShowTimer(true)}
            type="button"
          >
            <Play aria-hidden className="h-3.5 w-3.5" />
            {session ? "Focusへ戻る" : "集中を始める"}
          </button>
        </div>
        {error ? (
          <p className="mt-4 text-sm text-status-failed">{error}</p>
        ) : (
          <div className="mt-4 flex items-start gap-3">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-brand-muted text-brand">
              <TimerReset aria-hidden className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <p className="text-sm font-medium text-text-primary">
                {session
                  ? session.status === "paused"
                    ? "集中を一時停止中"
                    : "いま集中しています"
                  : "個人のFocusから始めます"}
              </p>
              <p className="mt-1 text-xs leading-5 text-text-muted">
                {session?.task?.title
                  ? session.task.title
                  : todayMinutes > 0
                    ? `今日 ${todayMinutes}分`
                    : "Channelへの参加は任意です。"}
              </p>
            </div>
          </div>
        )}
      </section>

      {showTimer && (
        <FocusTimerDialog onClose={() => setShowTimer(false)} onStateChange={setFocusState} />
      )}
    </>
  )
}

function ProjectPreview({
  onPatchView,
  projects,
  view,
}: {
  onPatchView: (view: HomeView) => void
  projects: DashboardProject[]
  view: HomeView
}) {
  const [catalog, setCatalog] = useState<Array<DashboardProject | Project>>(projects)
  const selected = catalog.find((project) => project.id === view.selectedProjectId) ?? null

  useEffect(() => {
    let active = true

    fetchProjects()
      .then((data) => {
        if (active && data.length > 0) setCatalog(data)
      })
      .catch((reason: unknown) => {
        console.error("[home] failed to load projects", reason)
      })

    return () => {
      active = false
    }
  }, [])

  return (
    <section className="rounded-xl border border-border-default bg-card p-4 shadow-sm sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-text-muted">
            プロジェクト
          </p>
          <h2 className="mt-1.5 text-[15px] font-semibold text-text-primary">
            {selected?.name ?? HOME_VIEW_CATALOG.project.title}
          </h2>
          {selected && (
            <p className="mt-1 text-xs text-text-muted">選んだプロジェクトのタスクから進めます。</p>
          )}
        </div>
        {selected && (
          <button
            className="inline-flex min-h-11 min-w-11 items-center justify-center text-xs font-semibold text-text-secondary hover:text-text-primary md:min-h-0 md:min-w-0"
            onClick={() => onPatchView({ ...view, selectedProjectId: null })}
            type="button"
          >
            選び直す
          </button>
        )}
      </div>
      {catalog.length === 0 ? (
        <div className="mt-6 text-center">
          <p className="text-sm font-semibold text-text-primary">先にプロジェクトをつくる</p>
          <p className="mt-2 text-xs leading-5 text-text-muted">
            選んだプロジェクトのタスクから始めるビューです。
          </p>
          <Link
            className="mt-5 inline-flex h-11 items-center justify-center rounded-xl bg-brand px-5 text-sm font-semibold text-brand-foreground transition-colors hover:bg-brand-hover"
            href="/projects"
          >
            新しいプロジェクトをつくる
          </Link>
        </div>
      ) : selected ? (
        <SelectedProjectTasks key={selected.id} projectId={selected.id} />
      ) : (
        <div className="mt-4">
          <p className="text-xs text-text-muted">始めるプロジェクトを1つ選びます。</p>
          <ul className="mt-2 divide-y divide-border-default">
            {catalog.map((project) => (
              <li key={project.id}>
                <button
                  className="flex min-h-12 w-full items-center gap-3 py-3 text-left outline-none transition-colors hover:text-brand focus-visible:ring-2 focus-visible:ring-brand/40"
                  onClick={() => onPatchView({ ...view, selectedProjectId: project.id })}
                  type="button"
                >
                  <Folder aria-hidden className="h-4 w-4 shrink-0 text-text-muted" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-text-primary">{project.name}</span>
                    <span className="mt-0.5 block text-xs text-text-muted">
                      実行中 {project.active_task_count} · 確認待ち {project.awaiting_approval_count}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}

function SelectedProjectTasks({
  projectId,
}: {
  projectId: string
}) {
  const [tasks, setTasks] = useState<Task[]>([])
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [openTaskId, setOpenTaskId] = useState<string | null>(null)

  const loadTasks = useCallback(() => {
    return fetchTasks({ project_id: projectId, limit: PREVIEW_TASK_LIMIT, incomplete: true })
      .then((data) => {
        setTasks(data.filter(isIncompleteTask))
        setError(null)
      })
      .catch((reason: unknown) => {
        setError(userFacingApiError(reason, "タスクを読み込めませんでした"))
      })
      .finally(() => {
        setLoaded(true)
      })
  }, [projectId])

  useEffect(() => {
    void loadTasks()
  }, [loadTasks])

  const closeTask = useCallback(() => {
    setOpenTaskId(null)
    void loadTasks()
  }, [loadTasks])

  const visible = tasks.slice(0, PROJECT_TASK_LIMIT)
  const hasMore = tasks.length > visible.length

  return (
    <>
      {!loaded ? (
        <p className="mt-4 text-sm text-text-muted">タスクを読み込み中…</p>
      ) : error ? (
        <p className="mt-4 text-sm text-status-failed">{error}</p>
      ) : visible.length === 0 ? (
        <p className="mt-4 text-sm text-text-secondary">このプロジェクトの未完了タスクはまだありません。</p>
      ) : (
        <>
          <p className="mt-4 text-xs text-text-muted">{tasks.length}件</p>
          <ul className="mt-2 space-y-2">
            {visible.map((task) => (
              <li key={task.id}>
                <HomeTaskRow hints={todayTaskHints(task)} task={task} onOpen={() => setOpenTaskId(task.id)} />
              </li>
            ))}
          </ul>
          {hasMore && (
            <Link
              className="mt-4 inline-flex items-center gap-1 text-xs font-semibold text-text-secondary hover:text-text-primary"
              href={`/projects/${projectId}`}
            >
              このプロジェクトのタスクをすべて見る
              <ArrowRight aria-hidden className="h-3.5 w-3.5" />
            </Link>
          )}
        </>
      )}

      {openTaskId && (
        <TaskDetailDialog appearance="task" onClose={closeTask} presentation="modal" size="wide" title="タスク詳細">
          <TaskDetailClient onClose={closeTask} presentation="popup" taskId={openTaskId} />
        </TaskDetailDialog>
      )}
    </>
  )
}

function ChannelPreview() {
  return (
    <section className="rounded-xl border border-border-default bg-card p-4 shadow-sm sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-text-muted">
            CHANNEL
          </p>
          <h2 className="mt-1.5 text-[15px] font-semibold text-text-primary">
            {HOME_VIEW_CATALOG.channel.title}
          </h2>
          <p className="mt-1 text-sm leading-6 text-text-secondary">
            {HOME_VIEW_CATALOG.channel.description}
          </p>
        </div>
        <Hash aria-hidden className="h-5 w-5 text-brand" />
      </div>
      <Link
        className="mt-4 inline-flex h-11 items-center justify-center rounded-xl bg-brand px-4 text-sm font-semibold text-brand-foreground transition-colors hover:bg-brand-hover"
        href="/channels"
      >
        Channelを見る
      </Link>
    </section>
  )
}

function LearnPreview() {
  return (
    <section className="rounded-xl border border-border-default bg-card p-4 shadow-sm sm:p-5">
      <div>
        <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-text-muted">
          LEARN
        </p>
        <h2 className="mt-1.5 text-[15px] font-semibold text-text-primary">
          {HOME_VIEW_CATALOG.learn.title}
        </h2>
        <p className="mt-1 text-sm leading-6 text-text-secondary">{HOME_VIEW_CATALOG.learn.description}</p>
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        <Link
          className="inline-flex h-11 items-center md:h-10 justify-center rounded-lg border border-border-default px-3 text-sm font-semibold text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
          href="/journal"
        >
          ジャーナルを開く
        </Link>
        <Link
          className="inline-flex h-11 items-center md:h-10 justify-center rounded-lg border border-border-default px-3 text-sm font-semibold text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
          href="/posts"
        >
          投稿
        </Link>
        <Link
          className="inline-flex h-11 items-center md:h-10 justify-center rounded-lg border border-border-default px-3 text-sm font-semibold text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
          href="/posts/new"
        >
          投稿を作成
        </Link>
      </div>
    </section>
  )
}
