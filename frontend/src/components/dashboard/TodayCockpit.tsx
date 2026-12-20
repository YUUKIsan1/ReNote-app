"use client"

import Link from "next/link"
import { useState } from "react"
import { Check, ChevronRight, Clock, Plus } from "lucide-react"
import { approveTask } from "@/lib/api/tasks"
import type { DashboardTask } from "@/types/dashboard"

interface Props {
  tasks: DashboardTask[]
  onApproved?: () => void
}

const STATUS_DOT: Record<string, string> = {
  waiting_approval: "bg-status-pending shadow-[0_0_6px_var(--color-status-pending)]",
  in_progress: "bg-status-running shadow-[0_0_6px_var(--color-status-running)]",
  approved: "bg-status-approved/70",
}

function isToday(iso: string | null, todayKey: string): boolean {
  return iso !== null && iso.startsWith(todayKey)
}

function formatDateLabel(todayKey: string): string {
  if (!todayKey) return ""

  const [, month, day] = todayKey.split("-")
  return `${Number(month)}/${Number(day)}`
}

export function TodayCockpit({ tasks, onApproved }: Props) {
  const [approvingId, setApprovingId] = useState<string | null>(null)
  const [approvingAll, setApprovingAll] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const todayKey = tasks[0]?.created_at.slice(0, 10) ?? ""

  const todays = tasks.filter(
    (t) =>
      isToday(t.created_at, todayKey) ||
      isToday(t.scheduled_at, todayKey) ||
      isToday(t.approved_at, todayKey),
  )

  const waiting = todays.filter((t) => t.status === "waiting_approval")
  const running = todays.filter((t) => t.status === "in_progress")
  const approvedToday = todays.filter(
    (t) => t.status === "approved" && isToday(t.approved_at, todayKey),
  )

  const totalToday = todays.length
  const progressPct =
    totalToday > 0 ? Math.round((approvedToday.length / totalToday) * 100) : 0

  const savedMinutes = approvedToday.reduce(
    (sum, t) => sum + t.time_budget_minutes,
    0,
  )
  const savedHours = (savedMinutes / 60).toFixed(1)

  async function handleApprove(taskId: string) {
    if (approvingId || approvingAll) return
    setApprovingId(taskId)
    setActionError(null)
    try {
      await approveTask(taskId)
      onApproved?.()
    } catch (error: unknown) {
      setActionError(error instanceof Error ? error.message : "承認に失敗しました")
    } finally {
      setApprovingId(null)
    }
  }

  async function handleApproveAll() {
    if (approvingId || approvingAll || waiting.length === 0) return
    setApprovingAll(true)
    setActionError(null)
    try {
      for (const task of waiting) {
        await approveTask(task.id)
      }
      onApproved?.()
    } catch (error: unknown) {
      setActionError(error instanceof Error ? error.message : "まとめて承認に失敗しました")
    } finally {
      setApprovingAll(false)
    }
  }

  return (
    <div className="app-surface relative overflow-hidden rounded-2xl p-5 transition-colors duration-200 hover:border-[#3a463e] sm:p-7 lg:p-8">
      <div className="pointer-events-none absolute right-[-8rem] top-[-10rem] h-80 w-80 rounded-full bg-brand/[0.06] blur-3xl" />

      <div className="relative flex items-start justify-between gap-5">
        <div>
          <p className="text-xl font-medium tracking-[-0.025em] text-text-primary sm:text-2xl">
            本日 <span className="tabular-nums">{totalToday}</span> 件の判断
          </p>
          <p className="mt-1.5 text-sm text-text-secondary">
            承認 <span className="tabular-nums text-text-primary">{approvedToday.length}</span>
            <span className="mx-1.5 text-text-muted">·</span>
            待機 <span className="tabular-nums text-text-primary">{waiting.length}</span>
            <span className="mx-1.5 text-text-muted">·</span>
            実行中 <span className="tabular-nums text-text-primary">{running.length}</span>
          </p>
        </div>
        <span className="text-xs font-medium text-text-muted tabular-nums">
          {formatDateLabel(todayKey)}
        </span>
      </div>

      <div className="relative mt-6 h-1.5 w-full overflow-hidden rounded-full bg-hover">
        <div
          className="h-full rounded-full bg-brand shadow-[0_0_14px_rgba(130,213,170,0.45)] transition-all duration-500 ease-out"
          style={{ width: `${progressPct}%` }}
        />
      </div>

      {actionError && (
        <p className="relative mt-4 text-sm text-status-failed">{actionError}</p>
      )}

      <div className="relative mt-8 space-y-6">
        {waiting.length > 0 && (
          <TaskGroup count={waiting.length} label="承認待ち">
            {waiting.map((task) => (
              <TaskRow
                actionable
                approving={approvingId === task.id || approvingAll}
                key={task.id}
                onApprove={() => void handleApprove(task.id)}
                task={task}
              />
            ))}
          </TaskGroup>
        )}
        {running.length > 0 && (
          <TaskGroup count={running.length} label="実行中">
            {running.map((task) => (
              <TaskRow key={task.id} task={task} />
            ))}
          </TaskGroup>
        )}
        {approvedToday.length > 0 && (
          <TaskGroup count={approvedToday.length} label="本日承認済み" muted>
            {approvedToday.map((task) => (
              <TaskRow dimmed key={task.id} task={task} />
            ))}
          </TaskGroup>
        )}
        {todays.length === 0 && (
          <p className="text-sm text-text-muted">本日の作業はまだありません。</p>
        )}
      </div>

      <div className="relative mt-8 flex items-center justify-between border-t border-border-default pt-5">
        <span className="text-sm text-text-secondary">
          節約時間 <span className="ml-1 text-text-primary tabular-nums">+{savedHours}h</span>
        </span>
        <div className="flex items-center gap-3">
          <Link
            href="/tasks/new"
            className="inline-flex items-center justify-center gap-2 rounded-lg border border-border-default px-4 py-2 text-sm font-medium text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
          >
            <Plus className="h-4 w-4" />
            作業を作成
          </Link>
          {waiting.length > 0 && (
            <button
              onClick={() => void handleApproveAll()}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-brand px-4 py-2 text-sm font-medium text-brand-foreground transition-colors hover:bg-brand-hover cursor-pointer disabled:opacity-50"
              disabled={approvingAll || approvingId !== null}
              type="button"
            >
              <Check className="h-4 w-4" />
              {approvingAll ? "承認中…" : "まとめて承認"}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

function TaskGroup({
  label,
  count,
  muted,
  children,
}: {
  label: string
  count: number
  muted?: boolean
  children: React.ReactNode
}) {
  return (
    <div>
      <div
        className={`flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.15em] ${
          muted ? "text-text-muted/70" : "text-text-muted"
        }`}
      >
        <span>{label}</span>
        <span className="tabular-nums">({count})</span>
      </div>
      <div className="mt-3">{children}</div>
    </div>
  )
}

function TaskRow({
  task,
  actionable,
  dimmed,
  approving,
  onApprove,
}: {
  task: DashboardTask
  actionable?: boolean
  dimmed?: boolean
  approving?: boolean
  onApprove?: () => void
}) {
  return (
    <div className="flex items-center gap-3 border-b border-border-default/50 py-3 last:border-b-0">
      <span className={`h-2 w-2 shrink-0 rounded-full ${STATUS_DOT[task.status] ?? "bg-text-muted"}`} />
      <span
        className={`flex-1 truncate text-[14px] ${
          dimmed ? "font-normal text-text-secondary" : "font-medium text-text-primary"
        }`}
      >
        {task.title}
      </span>
      <span className="inline-flex w-16 shrink-0 items-center justify-end gap-1 text-xs text-text-muted tabular-nums">
        <Clock className="h-3 w-3" />
        {task.time_budget_minutes}min
      </span>
      <div className="flex shrink-0 items-center gap-2">
        {actionable && (
          <button
            onClick={onApprove}
            className="inline-flex items-center justify-center gap-1 rounded-md bg-brand px-2.5 py-1 text-xs font-medium text-brand-foreground transition-colors hover:bg-brand-hover cursor-pointer disabled:opacity-50"
            disabled={approving}
            type="button"
          >
            <Check className="h-3 w-3" />
            {approving ? "承認中…" : "承認する"}
          </button>
        )}
        <Link
          className="inline-flex items-center justify-center gap-0.5 rounded-md border border-border-default px-2.5 py-1 text-xs font-medium text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
          href={`/tasks/${task.id}`}
        >
          詳細
          <ChevronRight className="h-3 w-3" />
        </Link>
      </div>
    </div>
  )
}
