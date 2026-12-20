import { ChevronDown, CircleDot } from "lucide-react"
import { useState } from "react"
import { STANDARD_STATUSES, TASK_STATUS_LABELS } from "@/lib/tasks/standard-statuses"
import type { CreateTaskInput } from "@/lib/api/tasks"
import type { ProjectStatusOption, Task } from "@/types/task"

export type InitialStatus = Pick<CreateTaskInput, "status" | "status_option_id">

export const TASK_CREATE_STATUS_WARNING = "選択したステータスが反映されませんでした。タスクの詳細で変更できます。"

export function taskCreateStatusMismatch(requested: InitialStatus, saved: Pick<Task, "status" | "status_option">) {
  return (requested.status !== undefined && requested.status !== saved.status) ||
    (requested.status_option_id !== undefined && requested.status_option_id !== saved.status_option?.id)
}

export function useTaskCreateStatus(options: ProjectStatusOption[]) {
  // An untouched select follows the server's first pending option, even after reordering.
  const [statusValue, setStatusValue] = useState("")
  const pending = options.find(option => option.canonical_status === "pending")
  const defaultValue = pending?.id ?? "pending"
  const choices = options.length ? [
    ...(!pending ? [{ value: "pending", label: TASK_STATUS_LABELS.pending }] : []),
    ...options.map(option => ({ value: option.id, label: option.name })),
  ] : STANDARD_STATUSES

  const value = statusValue || defaultValue
  const valid = choices.some(choice => choice.value === value)
  const status = STANDARD_STATUSES.find(item => item.value === value)
  const fields: InitialStatus = !statusValue || !valid
    ? {}
    : status ? { status: status.value } : { status_option_id: value }

  return {
    statusValue, setStatusValue, fields, valid,
    selectProps: {
      choices,
      value: valid ? value : "",
      onChange: (next: string) => setStatusValue(next === defaultValue ? "" : next),
    },
  }
}

export function TaskCreateStatus({ choices, value, onChange, disabled }: {
  choices: { value: string; label: string }[]
  value: string
  onChange: (value: string) => void
  disabled?: boolean
}) {
  return (
    <label className="block min-w-0 space-y-2 text-sm text-text-secondary">
      <span className="flex items-center gap-2"><CircleDot aria-hidden className="h-4 w-4" />ステータス</span>
      <span className="relative block">
        <select
          name="status"
          className="h-12 w-full min-w-0 appearance-none truncate rounded-lg border border-border-default bg-card pl-3 pr-10 text-base text-text-primary outline-none focus:border-brand focus:ring-2 focus:ring-brand/20 disabled:opacity-60"
          disabled={disabled}
          value={value}
          onChange={event => onChange(event.target.value)}
          aria-invalid={!value}
          required
        >
          {!value && <option value="" disabled>ステータスを選び直してください</option>}
          {choices.map(choice => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
        </select>
        <ChevronDown aria-hidden className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2" />
      </span>
    </label>
  )
}
