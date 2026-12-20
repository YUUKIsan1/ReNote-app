"use client"

import Link from "next/link"
import { useRouter, useSearchParams } from "next/navigation"
import { ArrowRight, CheckCircle2, TriangleAlert, X } from "lucide-react"
import { TASK_CREATE_STATUS_WARNING } from "@/components/tasks/TaskCreateStatus"
import { TaskStatusBadge } from "@/components/tasks/TaskStatusBadge"
import type { Task } from "@/types/task"

export function TaskCreatedNotice({
  taskId,
  taskTitle,
  task,
}: {
  taskId: string
  taskTitle?: string
  task?: Pick<Task, "status" | "status_option">
}) {
  const router = useRouter()
  const statusMismatch = useSearchParams().get("status_mismatch") === taskId

  function dismiss() {
    const url = new URL(window.location.href)
    url.searchParams.delete("created")
    url.searchParams.delete("status_mismatch")
    const nextPath = `${url.pathname}${url.search}${url.hash}`
    router.replace(nextPath)
  }

  return (
    <div className={`flex flex-col gap-3 rounded-lg border px-4 py-3 sm:flex-row sm:items-center sm:justify-between ${statusMismatch ? "border-status-pending/30 bg-status-pending/10" : "border-status-approved/30 bg-status-approved/10"}`}>
      <div className="flex min-w-0 items-start gap-3">
        {statusMismatch
          ? <TriangleAlert aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-status-pending" />
          : <CheckCircle2 aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-status-approved" />}
        <div className="min-w-0">
          <p className="text-sm font-semibold text-text-primary">作業を保存しました</p>
          {statusMismatch ? (
            <p role="alert" className="mt-1 text-sm text-text-primary">{TASK_CREATE_STATUS_WARNING}</p>
          ) : (
            <p className="mt-1 text-sm text-text-secondary">
              {taskTitle ? `「${taskTitle}」を一覧に反映しました。` : "保存した作業を一覧で確認できます。"}
              詳細は「詳細を開く」から確認できます。
            </p>
          )}
          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-text-secondary" role="status">
            {task ? (
              <>
                <span>現在のステータス</span>
                <TaskStatusBadge status={task.status} option={task.status_option} />
              </>
            ) : <span>ステータスは「詳細を開く」で確認できます。</span>}
          </div>
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <Link
          className="inline-flex h-11 items-center gap-2 rounded-md border border-border-default bg-card px-3 text-sm font-semibold text-text-secondary transition-colors hover:bg-hover hover:text-text-primary md:h-9"
          href={`/tasks/${taskId}`}
        >
          詳細を開く
          <ArrowRight aria-hidden className="h-3.5 w-3.5" />
        </Link>
        <button
          aria-label="通知を閉じる"
          className="inline-flex h-11 w-11 items-center justify-center rounded-md text-text-muted transition-colors hover:bg-hover hover:text-text-primary md:h-9 md:w-9"
          onClick={dismiss}
          type="button"
        >
          <X aria-hidden className="h-4 w-4" />
        </button>
      </div>
    </div>
  )
}
