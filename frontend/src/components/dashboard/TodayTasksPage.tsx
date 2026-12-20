"use client"

import Link from "next/link"
import { useEffect, useMemo, useState } from "react"
import { ArrowRight } from "lucide-react"
import { TaskListItem } from "@/components/tasks/TaskListItem"
import { fetchTasks } from "@/lib/api/tasks"
import { userFacingApiError } from "@/lib/api/client"
import { useTaskListRevision } from "@/lib/tasks/use-task-list-revision"
import type { Task } from "@/types/task"

export function TodayTasksPage({ empty = false }: { empty?: boolean }) {
  const taskListRevision = useTaskListRevision()
  const [tasks, setTasks] = useState<Task[]>([])
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const loading = !empty && !loaded
  const visibleError = empty ? null : error
  useEffect(() => {
    if (empty) return

    let active = true

    fetchTasks({ today: true })
      .then((data) => {
        if (!active) return
        setTasks(data)
        setError(null)
        setLoaded(true)
      })
      .catch((reason: unknown) => {
        if (!active) return
        setError(userFacingApiError(reason, "作業を読み込めませんでした"))
        setLoaded(true)
      })
      .finally(() => {
        if (active) setLoaded(true)
      })

    return () => {
      active = false
    }
  }, [empty, taskListRevision])

  const todayTasks = useMemo(
    () =>
      [...(empty ? [] : tasks)].sort((left, right) => {
        const leftDate = left.scheduled_at ?? left.created_at
        const rightDate = right.scheduled_at ?? right.created_at
        return new Date(leftDate).getTime() - new Date(rightDate).getTime()
      }),
    [empty, tasks],
  )

  if (loading) {
    return (
      <div className="space-y-3" aria-label="今日の作業を読み込み中">
        {[0, 1, 2].map((item) => (
          <div className="h-32 animate-pulse rounded-2xl border border-border-default bg-card" key={item} />
        ))}
      </div>
    )
  }

  if (visibleError) {
    return (
      <div className="rounded-2xl border border-status-failed/30 bg-status-failed/10 p-5 text-sm text-status-failed">
        {visibleError}
      </div>
    )
  }

  return (
    <div className="rounded-2xl border border-border-default bg-card p-4 sm:p-5">
      <div className="flex items-center justify-between gap-4 border-b border-border-default pb-4">
        <div className="flex min-w-0 items-center gap-2 text-sm font-semibold text-text-primary">
          <span className="tabular-nums text-text-muted">{todayTasks.length}件</span>
        </div>
        <Link
          className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-text-secondary transition-colors hover:text-text-primary"
          href="/tasks"
        >
          全作業
          <ArrowRight aria-hidden className="h-3.5 w-3.5" />
        </Link>
      </div>

      {todayTasks.length > 0 ? (
        <div className="mt-4 space-y-3">
          {todayTasks.map((task) => (
            <TaskListItem key={task.id} showProject task={task} />
          ))}
        </div>
      ) : (
        <div className="py-8 text-center">
          <p className="text-sm text-text-secondary">今日の作業はありません。</p>
          <Link
            className="mt-4 inline-flex h-10 items-center justify-center rounded-xl border border-border-default px-4 text-sm font-semibold text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
            href="/tasks/new"
          >
            作業を作成
          </Link>
        </div>
      )}
    </div>
  )
}
