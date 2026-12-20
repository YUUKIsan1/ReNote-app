"use client"

import Link from "next/link"
import { useMemo, useState, type DragEvent } from "react"
import { FolderKanban, UserRound } from "lucide-react"
import { RevisionCountBadge, TaskStatusBadge } from "@/components/tasks/TaskStatusBadge"
import type { Task, TaskStatus } from "@/types/task"

type BoardSectionKey = "needs_judgment" | "in_motion" | "archived"

const BOARD_SECTIONS: {
  key: BoardSectionKey
  label: string
  targetStatus: TaskStatus | null
  accepts: TaskStatus[]
}[] = [
  {
    key: "needs_judgment",
    label: "要判断",
    targetStatus: "waiting_approval",
    accepts: ["waiting_approval", "revising"],
  },
  {
    key: "in_motion",
    label: "進行中",
    targetStatus: "in_progress",
    accepts: ["pending", "in_progress", "failed"],
  },
  {
    key: "archived",
    label: "完了・保管",
    targetStatus: null,
    accepts: ["approved"],
  },
]

const TYPE_LABEL: Record<Task["delegation_type"], string> = {
  research: "リサーチ",
  draft: "下書き",
  code: "コード",
  review: "レビュー",
  other: "その他",
}

function nextOwner(task: Task) {
  if (task.status === "waiting_approval") {
    return { label: "確認が必要", Icon: UserRound }
  }
  if (task.status === "failed") {
    return { label: "Blocked", Icon: UserRound }
  }
  return null
}

export function WorkBoardSurface({
  onTransition,
  taskHref,
  tasks,
}: {
  onTransition: (taskId: string, status: TaskStatus) => Promise<void>
  taskHref?: (task: Task) => string
  tasks: Task[]
}) {
  const [draggingTaskId, setDraggingTaskId] = useState<string | null>(null)
  const [dropSectionKey, setDropSectionKey] = useState<BoardSectionKey | null>(null)
  const sections = useMemo(
    () =>
      BOARD_SECTIONS.map((section) => ({
        ...section,
        tasks: tasks.filter((task) => section.accepts.includes(task.status)),
      })),
    [tasks],
  )

  function handleDrop(
    event: DragEvent<HTMLElement>,
    sectionKey: BoardSectionKey,
    status: TaskStatus | null,
  ) {
    event.preventDefault()
    if (!draggingTaskId || !status) {
      setDraggingTaskId(null)
      setDropSectionKey(null)
      return
    }

    const task = tasks.find((item) => item.id === draggingTaskId)
    if (task && task.status !== status) {
      void onTransition(task.id, status)
    }

    setDraggingTaskId(null)
    setDropSectionKey(null)
  }

  return (
    <div className="grid auto-cols-[minmax(280px,1fr)] grid-flow-col gap-3 overflow-x-auto pb-2 lg:grid-flow-row lg:grid-cols-3">
      {sections.map((section) => {
        const isDropTarget = section.targetStatus !== null && dropSectionKey === section.key

        return (
          <section
            className={`flex min-h-[420px] flex-col rounded-xl border bg-secondary/60 transition-colors ${
              isDropTarget ? "border-brand/50 ring-2 ring-brand/20" : "border-border-default"
            }`}
            key={section.key}
            onDragLeave={() => {
              setDropSectionKey((current) => (current === section.key ? null : current))
            }}
            onDragOver={(event) => {
              if (!section.targetStatus) return
              event.preventDefault()
              setDropSectionKey(section.key)
            }}
            onDrop={(event) => handleDrop(event, section.key, section.targetStatus)}
          >
            <header className="border-b border-border-default px-3 py-3">
              <h2 className="text-sm font-semibold text-text-primary">
                {section.label}
                <span className="ml-2 text-text-muted tabular-nums">· {section.tasks.length}</span>
              </h2>
            </header>

            <div className="flex flex-1 flex-col gap-2 p-2">
              {section.tasks.length === 0 && (
                <div className="flex min-h-24 items-center justify-center rounded-lg border border-dashed border-border-default px-3 text-center text-xs text-text-muted">
                  この状態の作業はありません
                </div>
              )}

              {section.tasks.map((task) => (
                <WorkBoardCard
                  dragging={draggingTaskId === task.id}
                  key={task.id}
                  onDragEnd={() => {
                    setDraggingTaskId(null)
                    setDropSectionKey(null)
                  }}
                  onDragStart={() => setDraggingTaskId(task.id)}
                  movable={task.status !== "approved"}
                  task={task}
                  taskHref={taskHref?.(task)}
                />
              ))}
            </div>
          </section>
        )
      })}
    </div>
  )
}

function WorkBoardCard({
  dragging,
  onDragEnd,
  onDragStart,
  movable,
  task,
  taskHref,
}: {
  dragging: boolean
  onDragEnd: () => void
  onDragStart: () => void
  movable: boolean
  task: Task
  taskHref?: string
}) {
  const owner = nextOwner(task)
  const OwnerIcon = owner?.Icon

  return (
    <article
      className={`rounded-lg border border-border-default bg-card p-3 transition-colors hover:border-brand/40 hover:bg-hover/40 ${
        movable ? "cursor-grab active:cursor-grabbing" : ""
      } ${
        dragging ? "opacity-45" : ""
      }`}
      draggable={movable}
      onDragEnd={onDragEnd}
      onDragStart={onDragStart}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <TaskStatusBadge option={task.status_option} status={task.status} />
        {task.revision_count > 0 && <RevisionCountBadge count={task.revision_count} />}
        {owner && OwnerIcon && (
          <span className="inline-flex h-6 items-center gap-1 rounded-md bg-secondary px-2 text-[11px] font-semibold text-text-secondary">
            <OwnerIcon aria-hidden className="h-3 w-3" />
            {owner.label}
          </span>
        )}
      </div>

      <Link
        className="mt-3 line-clamp-2 block text-sm font-semibold leading-5 text-text-primary transition-colors hover:text-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
        data-task-peek-trigger={task.id}
        href={taskHref ?? `/tasks/${task.id}`}
        onClick={(event) => event.stopPropagation()}
      >
        {task.title}
      </Link>

      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-text-muted">
        <span>{TYPE_LABEL[task.delegation_type]}</span>
        {task.project_id && task.project_name && (
          <Link
            className="inline-flex items-center gap-1 transition-colors hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
            href={`/projects/${task.project_id}?view=board`}
          >
            <FolderKanban aria-hidden className="h-3.5 w-3.5" />
            {task.project_name}
          </Link>
        )}
      </div>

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
