import type { ProjectStatusOption, Task, TaskFilters, TaskStatus } from "@/types/task"

export interface Project {
  id: string
  name: string
  description: string
  outcome: string
  board_settings: ProjectBoardSettings
  active_task_count: number
  awaiting_approval_count: number
  /** Task status pending — switcher Ready badge */
  ready_task_count: number
  /** Task status failed — switcher Blocked badge */
  blocked_task_count: number
  /** Unpublished Post documents — switcher 「公開可」 badge */
  ready_to_publish_count: number
  last_activity_at: string
  created_at?: string | null
  /** Optional until the Worker with explicit Project completion is deployed. */
  completed_at?: string | null
  role: "owner" | "editor"
  can_manage_invite: boolean
}
/** Optional while the frontend and Worker are on different deployment versions. */
export interface ProjectListItem extends Project {
  total_task_count?: number
  completed_task_count?: number
  nearest_scheduled_at?: string | null
}
export type ProjectInboxSectionKey = "needs_judgment" | "in_motion" | "archived"
export interface ProjectBoardSettings { lane_labels?: Partial<Record<ProjectInboxSectionKey, string>> }
export interface ProjectDetail extends Project {
  task_counts_by_status: Record<TaskStatus, number>
  status_options: ProjectStatusOption[]
  /** Missing on older Workers. A null count means no document access. */
  document_count?: number | null
  nearest_scheduled_at?: string | null
}
export interface ProjectTasks { project: Pick<Project, "id" | "name">; status_options?: ProjectStatusOption[]; tasks: Task[]; next_cursor?: string | null }
export type ProjectTaskFilters = Pick<TaskFilters, "status" | "delegation_type"> & { status_option_id?: string; limit?: number; cursor?: string; view?: "story"; scope?: "active" | "next" | "references" }
export interface ProjectInboxSection { key: ProjectInboxSectionKey; label: string; tasks: Task[] }
export interface ProjectTaskProgress {
  remaining: number
  ready: number
  in_progress: number
  blocked: number
  close_waiting: number
  completed: number
}
export interface ProjectProductionProgress {
  drafts: number
  review_waiting: number
  ready_to_publish: number
  published: number
}
export interface ProjectProgress {
  tasks: ProjectTaskProgress
  production: ProjectProductionProgress
}
export interface ProjectInbox {
  project: Pick<Project, "id" | "name" | "outcome" | "board_settings" | "role" | "can_manage_invite"> & { status_options: ProjectStatusOption[] }
  sections: ProjectInboxSection[]
  progress?: ProjectProgress
}
export interface GlobalWorkInbox { section: { key: "needs_judgment"; label: string }; tasks: Task[] }

/** Minimal, body-free timeline response. */
export type ProjectTimelineProject = Pick<ProjectListItem, "id" | "name" | "role" | "completed_at" | "total_task_count" | "completed_task_count">
export type ProjectTimelineTask = Pick<Task, "id" | "title" | "status" | "status_option" | "scheduled_at" | "approved_at"> & { project_id: string }
export interface ProjectTimeline { projects: ProjectTimelineProject[]; tasks: ProjectTimelineTask[]; truncated: boolean }
