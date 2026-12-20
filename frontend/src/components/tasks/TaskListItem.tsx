"use client"

import Link from "next/link"
import { useEffect, useId, useRef, useState } from "react"
import { ArrowRight, Clock3, FolderKanban, Loader2, MoreHorizontal, Pencil, TimerReset, Trash2 } from "lucide-react"
import { RevisionCountBadge, TaskStatusBadge, TaskStatusPicker } from "@/components/tasks/TaskStatusBadge"
import { completedWeekdayLabel } from "@/lib/home/today-tasks"
import type { ProjectStatusOption, Task } from "@/types/task"

function formatElapsed(iso: string) {
  const elapsedMs = Date.now() - new Date(iso).getTime()
  const hours = Math.max(0, Math.floor(elapsedMs / 1000 / 60 / 60))

  if (hours < 1) return "1h 未満"
  if (hours < 24) return `${hours}h`
  return `${Math.floor(hours / 24)}d`
}

function taskSummary(task: Task) {
  return task.description?.trim() || task.source_memo?.memo_text?.trim() || task.source_memo_text?.trim() || ""
}

function taskAction(status: Task["status"]) {
  if (status === "waiting_approval") return "確認する"
  if (status === "approved") return "見る"
  if (status === "failed") return "確認する"
  return "開く"
}

export function TaskListItem({
  href,
  highlighted = false,
  showProject = true,
  task,
  statusOptions = [],
  editHref,
  deleting = false,
  onDelete,
  onStatusChange,
}: {
  href?: string
  highlighted?: boolean
  showProject?: boolean
  task: Task
  statusOptions?: ProjectStatusOption[]
  editHref?: string
  deleting?: boolean
  onDelete?: (task: Task) => Promise<void>
  onStatusChange?: (taskId: string, option: ProjectStatusOption) => Promise<void>
}) {
  const action = taskAction(task.status)
  const requiresDecision = task.status === "waiting_approval"
  const detailHref = href ?? `/tasks/${task.id}`
  const summary = taskSummary(task)

  return (
    <article
      className={`group relative rounded-2xl border bg-card p-3 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 sm:p-5 ${
        highlighted
          ? "border-brand/60 ring-2 ring-brand/20"
          : "border-border-default hover:border-brand/40 hover:bg-hover/40"
      }`}
      data-task-peek-trigger={task.id}
      id={`task-row-${task.id}`}
      tabIndex={-1}
    >
      {/* Mobile: primary actions only */}
      <div className="flex items-start gap-2 sm:hidden">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <TaskStatusBadge option={task.status_option} status={task.status} />
            {task.revision_count > 0 && <RevisionCountBadge count={task.revision_count} />}
          </div>
          <Link
            href={detailHref}
            className="mt-2 block truncate text-sm font-semibold leading-5 text-text-primary after:absolute after:inset-0 after:content-[''] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
          >
            {task.title}
          </Link>
        </div>
        <div className="relative z-10 flex shrink-0 items-center gap-1">
          <Link
            aria-label={`${task.title}: ${action}`}
            href={detailHref}
            className={`inline-flex h-11 items-center justify-center gap-1 rounded-lg px-3 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 ${
              requiresDecision
                ? "bg-brand text-brand-foreground hover:bg-brand-hover"
                : "border border-border-default text-text-secondary hover:bg-hover hover:text-text-primary"
            }`}
          >
            {action}
          </Link>
          <TaskActionsMenu
            deleting={deleting}
            detailHref={detailHref}
            editHref={editHref}
            onDelete={onDelete}
            onStatusChange={onStatusChange}
            showProject={showProject}
            statusOptions={statusOptions}
            task={task}
          />
        </div>
      </div>

      {/* Desktop / tablet: richer layout */}
      <div className="hidden gap-5 sm:grid lg:grid-cols-[minmax(0,1fr)_160px] lg:items-center">
        <div className="min-w-0">
          {showProject && (
            <div className="mb-2">
              {task.project_id && task.project_name ? (
                <Link
                  href={`/projects/${task.project_id}`}
                  className="inline-flex max-w-full items-center gap-1.5 text-xs font-semibold text-brand transition-colors hover:text-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
                >
                  <FolderKanban aria-hidden className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{task.project_name}</span>
                </Link>
              ) : (
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-text-muted">
                  <FolderKanban aria-hidden className="h-3.5 w-3.5" />
                  プロジェクト未設定
                </span>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            {onStatusChange && statusOptions.length > 0 ? (
              <TaskStatusPicker options={statusOptions} onChange={(option) => onStatusChange(task.id, option)} task={task} />
            ) : (
              <TaskStatusBadge option={task.status_option} status={task.status} />
            )}
            {task.revision_count > 0 && <RevisionCountBadge count={task.revision_count} />}
          </div>

          <Link
            href={detailHref}
            className="mt-3 block text-base font-semibold leading-6 text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 sm:text-lg"
          >
            {task.title}
          </Link>

          {summary ? (
            <p className="mt-2 line-clamp-2 text-sm leading-6 text-text-secondary">
              {summary}
            </p>
          ) : null}

          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-text-muted">
            <span className="inline-flex items-center gap-1.5">
              <Clock3 aria-hidden className="h-3.5 w-3.5" />
              作成から {formatElapsed(task.created_at)}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <TimerReset aria-hidden className="h-3.5 w-3.5" />
              目安 {task.time_budget_minutes}分
            </span>
            {task.status === "approved" && completedWeekdayLabel(task.approved_at) && (
              <span className="inline-flex items-center gap-1.5">
                {completedWeekdayLabel(task.approved_at)}に消化
              </span>
            )}
          </div>

          {task.labels.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-1.5">
              {task.labels.slice(0, 3).map((label) => (
                <span
                  className="inline-flex h-6 items-center rounded-lg border border-border-default bg-primary px-2 text-xs font-medium text-text-secondary"
                  key={label}
                >
                  {label}
                </span>
              ))}
            </div>
          )}
        </div>

        <div className="flex items-center gap-2 lg:justify-self-end">
          <Link
            aria-label={`${task.title}: ${action}`}
            href={detailHref}
            className={`inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl px-4 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 lg:w-auto ${
              requiresDecision
                ? "bg-brand text-brand-foreground hover:bg-brand-hover"
                : "border border-border-default text-text-secondary hover:bg-hover hover:text-text-primary"
            }`}
          >
            {action}
            <ArrowRight aria-hidden className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
          </Link>
          {(editHref || onDelete) && (
            <TaskActionsMenu
              deleting={deleting}
              detailHref={detailHref}
              editHref={editHref}
              onDelete={onDelete}
              onStatusChange={onStatusChange}
              showProject={showProject}
              statusOptions={statusOptions}
              task={task}
            />
          )}
        </div>
      </div>
    </article>
  )
}

export function TaskActionsMenu({
  deleting = false,
  detailHref,
  editHref,
  onDelete,
  onStatusChange,
  showProject,
  statusOptions,
  task,
}: {
  deleting?: boolean
  detailHref: string
  editHref?: string
  onDelete?: (task: Task) => Promise<void>
  onStatusChange?: (taskId: string, option: ProjectStatusOption) => Promise<void>
  showProject: boolean
  statusOptions: ProjectStatusOption[]
  task: Task
}) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const menuId = useId()

  useEffect(() => {
    if (!open) return

    function onPointerDown(event: MouseEvent) {
      if (rootRef.current?.contains(event.target as Node)) return
      setOpen(false)
    }

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false)
    }

    document.addEventListener("mousedown", onPointerDown)
    window.addEventListener("keydown", onKeyDown)
    return () => {
      document.removeEventListener("mousedown", onPointerDown)
      window.removeEventListener("keydown", onKeyDown)
    }
  }, [open])

  return (
    <div className="relative" ref={rootRef}>
      <button
        aria-controls={menuId}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={`${task.title}のメニュー`}
        className="grid h-11 w-11 place-items-center rounded-lg border border-border-default text-text-muted md:h-10 md:w-10 transition-colors hover:bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 disabled:cursor-not-allowed disabled:opacity-50"
        disabled={deleting}
        onClick={() => setOpen((current) => !current)}
        type="button"
      >
        <MoreHorizontal aria-hidden className="h-4 w-4" />
      </button>
      {open && (
        <div
          className="absolute right-0 z-20 mt-1 w-52 rounded-lg border border-border-default bg-card p-1 shadow-lg"
          id={menuId}
          role="menu"
        >
          <Link
            className="flex h-11 items-center rounded-md px-3 text-sm text-text-primary hover:bg-hover md:h-9"
            href={detailHref}
            onClick={() => setOpen(false)}
            role="menuitem"
          >
            詳細を開く
          </Link>
          {editHref && (
            <Link
              className="flex h-11 items-center gap-2 rounded-md px-3 text-sm text-text-primary hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 md:h-10"
              href={editHref}
              onClick={() => setOpen(false)}
              role="menuitem"
            >
              <Pencil aria-hidden className="h-4 w-4 text-text-muted" />
              編集
            </Link>
          )}
          {showProject && task.project_id && (
            <Link
              className="flex h-11 items-center rounded-md px-3 text-sm text-text-primary hover:bg-hover md:h-9"
              href={`/projects/${task.project_id}`}
              onClick={() => setOpen(false)}
              role="menuitem"
            >
              プロジェクトを開く
            </Link>
          )}
          {onStatusChange && statusOptions.length > 0 && (
            <div className="border-t border-border-default pt-1">
              <p className="px-3 py-1 text-[11px] font-semibold text-text-muted">ステータス</p>
              {statusOptions.map((option) => (
                <button
                  className="flex h-11 w-full items-center rounded-md px-3 text-left text-sm text-text-primary hover:bg-hover md:h-9"
                  key={option.id}
                  onClick={() => {
                    setOpen(false)
                    void onStatusChange(task.id, option)
                  }}
                  role="menuitem"
                  type="button"
                >
                  {option.name}
                </button>
              ))}
            </div>
          )}
          {onDelete && (
            <div className="border-t border-border-default pt-1">
              <button
                className="flex h-11 w-full items-center gap-2 rounded-md px-3 text-left text-sm text-status-failed hover:bg-status-failed/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-status-failed/40 md:h-10"
                disabled={deleting}
                onClick={() => {
                  setOpen(false)
                  void onDelete(task)
                }}
                role="menuitem"
                type="button"
              >
                {deleting ? <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> : <Trash2 aria-hidden className="h-4 w-4" />}
                {deleting ? "削除中…" : "削除"}
              </button>
            </div>
          )}
          <p className="border-t border-border-default px-3 py-2 text-[11px] text-text-muted">
            作成から {formatElapsed(task.created_at)} · 目安 {task.time_budget_minutes}分
          </p>
        </div>
      )}
    </div>
  )
}
