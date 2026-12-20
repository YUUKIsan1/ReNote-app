import type { DelegationType } from "../../types/task"

export const SIMPLE_TASK_CREATE = {
  delegationType: "other" as DelegationType,
  timeBudgetMinutes: 30,
  titlePlaceholder: "何をする？",
}

export function simpleTaskCreatePayload(input: {
  title: string
  sourceMemoText: string
  timeBudgetMinutes: number
  scheduledAt: string
  projectId: string
  externalUrl: string
  labels?: string[]
  checklist?: string[]
}) {
  return {
    title: input.title,
    source_memo_text: input.sourceMemoText,
    description: input.sourceMemoText,
    delegation_type: SIMPLE_TASK_CREATE.delegationType,
    time_budget_minutes: input.timeBudgetMinutes,
    scheduled_at: input.scheduledAt || undefined,
    project_id: input.projectId || undefined,
    objective: "",
    expected_output: "",
    labels: input.labels,
    checklist: (input.checklist ?? []).map(item => item.trim()).filter(Boolean).slice(0, 20).map(item => item.slice(0, 120)),
    external_url: input.externalUrl.trim() || null,
  }
}
