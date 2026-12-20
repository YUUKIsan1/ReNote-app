import { apiFetch } from "@/lib/api/client"
import type { InvalidVisitedRef } from "@/lib/last-visited/records"

export type ResumeKind =
  | "scheduled_task"
  | "in_progress_task"
  | "last_opened"
  | "suggested_memos"
  | "remaining"

export interface ResumeTarget {
  kind: ResumeKind
  task_id?: string
  memo_id?: string
  document_id?: string
  title?: string
  count?: number
}

export interface ResumeItem {
  project_id: string
  project_name: string
  resume: ResumeTarget
  last_activity_at: string | null
}

export interface HomeResumeResponse {
  items: ResumeItem[]
  invalid_visited: InvalidVisitedRef[]
}

export async function fetchHomeResume(visited: string[]): Promise<HomeResumeResponse> {
  const query = new URLSearchParams()
  for (const ref of visited) query.append("visited", ref)
  const suffix = query.size ? `?${query.toString()}` : ""
  return apiFetch<HomeResumeResponse>(`/api/v1/home/resume${suffix}`, {
    cache: "no-store",
  })
}
