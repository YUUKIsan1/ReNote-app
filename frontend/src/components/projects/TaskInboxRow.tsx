import Link from "next/link"
import { TaskStatusBadge } from "@/components/tasks/TaskStatusBadge"
import type { Task } from "@/types/task"

function formatDate(iso: string) {
  const date = new Date(iso)
  return `${date.getMonth() + 1}/${date.getDate()}`
}

function nextActionLabel(status: Task["status"]) {
  if (status === "waiting_approval") return "判断する"
  if (status === "revising") return "確認する"
  if (status === "approved") return "成果を見る"
  return "開く"
}

export function TaskInboxRow({
  highlighted = false,
  showProject = false,
  task,
}: {
  highlighted?: boolean
  showProject?: boolean
  task: Task
}) {
  return (
    <Link
      className={`flex items-center gap-4 rounded-lg border bg-card px-4 py-3 transition-colors ${
        highlighted
          ? "border-brand/60 ring-2 ring-brand/20"
          : "border-border-default hover:border-brand/40 hover:bg-hover/40"
      }`}
      href={`/tasks/${task.id}`}
    >
      <div className="min-w-0 flex-1">
        {showProject && task.project_name && (
          <p className="truncate text-xs font-medium text-text-muted">{task.project_name}</p>
        )}
        <p className="truncate text-sm font-semibold text-text-primary">{task.title}</p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <TaskStatusBadge option={task.status_option} status={task.status} />
          <span className="text-xs text-text-muted tabular-nums">
            {formatDate(task.scheduled_at ?? task.created_at)}
          </span>
        </div>
      </div>
      <span className="shrink-0 text-xs font-semibold text-text-secondary">
        {nextActionLabel(task.status)}
      </span>
    </Link>
  )
}
