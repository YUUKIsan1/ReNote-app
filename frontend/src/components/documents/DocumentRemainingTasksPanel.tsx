"use client"

import { useEffect, useMemo, useState } from "react"
import Link from "next/link"
import { ListTodo, Loader2 } from "lucide-react"
import { fetchTasks, PREVIEW_TASK_LIMIT } from "@/lib/api/tasks"
import {
  DOCUMENT_REMAINING_TASK_LIST_CAP,
  capDocumentRemainingTasks,
  filterDocumentRemainingTasks,
} from "@/lib/documents/remaining-tasks"
import { TASK_STATUS_LABELS } from "@/lib/tasks/standard-statuses"
import { projectViewPath } from "@/lib/projects/project-view"
import { useTaskListRevision } from "@/lib/tasks/use-task-list-revision"
import type { Task } from "@/types/task"

type RemainingTasksResult = { projectId: string; state: "ready" | "error"; tasks: Task[] }

/**
 * Compact remaining-task list for Document detail.
 * Relation = same Project as the Document; lanes = Ready / Blocked / Close待ち.
 */
export function DocumentRemainingTasksPanel({
  projectId,
}: {
  projectId: string | null | undefined
}) {
  const taskListRevision = useTaskListRevision()
  const [result, setResult] = useState<RemainingTasksResult | null>(null)

  useEffect(() => {
    if (!projectId) return

    let active = true

    fetchTasks({
      project_id: projectId,
      incomplete: true,
      limit: PREVIEW_TASK_LIMIT,
    })
      .then((rows) => {
        if (!active) return
        setResult({ projectId, state: "ready", tasks: filterDocumentRemainingTasks(rows) })
      })
      .catch((fetchError: unknown) => {
        console.error("[documents] failed to fetch remaining tasks", fetchError)
        if (!active) return
        setResult({ projectId, state: "error", tasks: [] })
      })

    return () => {
      active = false
    }
  }, [projectId, taskListRevision])

  const current = projectId && result?.projectId === projectId ? result : null

  const { visible, overflowCount } = useMemo(
    () => capDocumentRemainingTasks(current?.tasks ?? [], DOCUMENT_REMAINING_TASK_LIST_CAP),
    [current],
  )

  // Prefer hide when Document has no project (no relation → no remaining list).
  if (!projectId) return null

  const boardHref = projectViewPath(projectId, "board")

  return (
    <section className="min-w-0 rounded-md border border-border-default bg-card p-4">
      <div className="mb-3 flex items-center gap-2">
        <ListTodo aria-hidden className="h-4 w-4 text-text-secondary" />
        <h2 className="text-sm font-semibold text-text-primary">残っているタスク</h2>
      </div>

      {current === null ? (
        <p className="flex items-center gap-2 text-xs text-text-muted">
          <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" />
          読み込み中…
        </p>
      ) : null}

      {current?.state === "error" ? (
        <p className="text-xs text-text-muted">残件を取得できませんでした</p>
      ) : null}

      {current?.state === "ready" && current.tasks.length === 0 ? (
        <p className="text-sm text-text-muted">残っているタスクはありません</p>
      ) : null}

      {current?.state === "ready" && visible.length > 0 ? (
        <div className="divide-y divide-border-default border-y border-border-default">
          {visible.map((task) => (
            <Link
              className="flex min-h-10 items-center gap-2 py-2 text-sm transition-colors hover:bg-hover/40"
              href={`/tasks/${task.id}`}
              key={task.id}
            >
              <span className="min-w-0 flex-1 truncate font-medium text-text-secondary hover:text-text-primary">
                {task.title}
              </span>
              <span className="shrink-0 rounded border border-border-default px-1.5 py-0.5 text-[10px] font-semibold text-text-muted">
                {TASK_STATUS_LABELS[task.status]}
              </span>
            </Link>
          ))}
        </div>
      ) : null}

      {current?.state === "ready" && overflowCount > 0 ? (
        <Link
          className="mt-2 inline-flex text-xs font-semibold text-brand transition-colors hover:text-brand-hover"
          href={boardHref}
        >
          ほか {overflowCount}件
        </Link>
      ) : null}
    </section>
  )
}
