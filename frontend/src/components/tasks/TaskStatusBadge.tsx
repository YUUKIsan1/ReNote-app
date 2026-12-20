import { useEffect, useRef, useState } from "react"
import type { ProjectStatusOption, Task, TaskStatus } from "@/types/task"

const STATUS_META: Record<TaskStatus, { label: string; className: string }> = {
  pending: {
    label: "Ready",
    className: "border-status-pending/30 bg-status-pending/10 text-status-pending",
  },
  in_progress: {
    label: "進行中",
    className: "border-status-running/30 bg-status-running/10 text-status-running",
  },
  waiting_approval: {
    label: "Close待ち",
    className: "border-status-pending/30 bg-status-pending/10 text-status-pending",
  },
  approved: {
    label: "完了",
    className: "border-status-approved/30 bg-status-approved/10 text-status-approved",
  },
  revising: {
    label: "手直し中",
    className: "border-status-revising/30 bg-status-revising/10 text-status-revising",
  },
  failed: {
    label: "Blocked",
    className: "border-status-failed/30 bg-status-failed/10 text-status-failed",
  },
}

export function TaskStatusBadge({ status, option }: { status: TaskStatus; option?: ProjectStatusOption | null }) {
  const meta = STATUS_META[status]
  const matchingOption = option?.canonical_status === status ? option : null
  const label = matchingOption?.name ?? meta.label
  const className = matchingOption ? optionColorClass(matchingOption.color) : meta.className

  return (
    <span className={`inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-xs font-semibold ${className}`}>
      <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-current" />
      {label}
    </span>
  )
}

export function TaskStatusPicker({
  task,
  options,
  onChange,
}: {
  task: Task
  options: ProjectStatusOption[]
  onChange: (option: ProjectStatusOption) => Promise<void>
}) {
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const pickerRef = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    if (!open) return

    function closeOnOutside(event: MouseEvent) {
      if (pickerRef.current && !pickerRef.current.contains(event.target as Node)) setOpen(false)
    }
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false)
    }

    document.addEventListener("mousedown", closeOnOutside)
    document.addEventListener("keydown", closeOnEscape)
    return () => {
      document.removeEventListener("mousedown", closeOnOutside)
      document.removeEventListener("keydown", closeOnEscape)
    }
  }, [open])

  async function select(option: ProjectStatusOption) {
    if ((option.id === task.status_option?.id && option.canonical_status === task.status) || saving) return setOpen(false)
    setSaving(true)
    try {
      await onChange(option)
      setOpen(false)
    } finally {
      setSaving(false)
    }
  }

  return (
    <span ref={pickerRef} className="relative inline-flex" onClick={(event) => event.stopPropagation()}>
      <button
        type="button"
        aria-expanded={open}
        aria-haspopup="listbox"
        className="rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
        onClick={() => setOpen((current) => !current)}
      >
        <TaskStatusBadge option={task.status_option} status={task.status} />
      </button>
      {open && (
        <div className="absolute left-0 top-full z-20 mt-1 min-w-36 rounded-lg border border-border-default bg-card p-1 shadow-lg" role="listbox">
          {options.map((option) => (
            <button
              className="flex w-full items-center rounded-md px-2 py-1.5 text-left text-xs text-text-primary hover:bg-hover"
              key={option.id}
              role="option"
              aria-selected={option.id === task.status_option?.id && option.canonical_status === task.status}
              type="button"
              onClick={() => void select(option)}
            >
              <TaskStatusBadge option={option} status={option.canonical_status} />
            </button>
          ))}
        </div>
      )}
    </span>
  )
}

function optionColorClass(color: ProjectStatusOption["color"]) {
  return {
    gray: "border-border-default bg-secondary text-text-secondary",
    blue: "border-status-running/30 bg-status-running/10 text-status-running",
    purple: "border-status-revising/30 bg-status-revising/10 text-status-revising",
    green: "border-status-approved/30 bg-status-approved/10 text-status-approved",
    red: "border-status-failed/30 bg-status-failed/10 text-status-failed",
    yellow: "border-status-pending/30 bg-status-pending/10 text-status-pending",
  }[color]
}

export function RevisionCountBadge({ count }: { count: number }) {
  const isFresh = count === 0

  return (
    <span
      className={`inline-flex h-7 items-center rounded-md border px-2.5 text-xs font-semibold tabular-nums ${
        isFresh
          ? "border-status-approved/30 bg-status-approved/10 text-status-approved"
          : "border-status-revising/30 bg-status-revising/10 text-status-revising"
      }`}
    >
      {count} 修正
    </span>
  )
}
