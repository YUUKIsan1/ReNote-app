export type TaskStatus =
  | "pending"
  | "in_progress"
  | "waiting_approval"
  | "approved"
  | "revising"
  | "failed"

export type ProjectStatusCategory = "todo" | "in_progress" | "complete"
export type ProjectStatusColor = "gray" | "blue" | "purple" | "green" | "red" | "yellow"

export interface ProjectStatusOption {
  id: string
  key: string
  name: string
  category: ProjectStatusCategory
  color: ProjectStatusColor
  position: number
  canonical_status: TaskStatus
}

export type DelegationType = "research" | "draft" | "code" | "review" | "other"

export type TaskSectionStatus = "ok" | "revising"

export interface TaskSection {
  heading: string
  status: TaskSectionStatus
  revision_note: string | null
}

export interface TaskSourceMemo {
  id: string | null
  memo_text: string
}

export interface TaskRelatedDocument {
  id: string
  title: string
  document_type: "research" | "draft" | "code" | "review"
  generated_at: string
}

export interface TaskStatusEvent {
  id: string
  event_type: "created" | "status_changed"
  from_status: TaskStatus | null
  to_status: TaskStatus
  created_at: string
}

export interface Task {
  offline_pending?: boolean
  id: string
  title: string
  status: TaskStatus
  status_option?: ProjectStatusOption | null
  delegation_type: DelegationType
  revision_count: number
  board_position: number
  time_budget_minutes: number
  created_at: string
  scheduled_at: string | null
  approved_at: string | null
  project_id: string | null
  project_name: string | null
  labels: string[]
  external_url?: string | null
  description?: string
  source_memo: TaskSourceMemo | null
  source_memo_text?: string
  objective?: string
  expected_output?: string
  ai_plan?: string[]
  checklist?: string[]
  output_markdown?: string
  sections?: TaskSection[]
  related_documents?: TaskRelatedDocument[]
  status_events?: TaskStatusEvent[]
}

export interface TaskFilters {
  today?: boolean
  status?: TaskStatus | ""
  project_id?: string
  delegation_type?: DelegationType | ""
  q?: string
  limit?: number
  incomplete?: boolean
  preview?: "home" | "next_actions" | "project_list" | "recent_completed"
  preview_period?: "today" | "week"
  preview_sources?: Array<"scheduled_today" | "chosen_today" | "overdue" | "in_progress">
  selected_task_ids?: string[]
}
