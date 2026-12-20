import {
  emptyAchievement,
  type DashboardAnnouncement,
  type DashboardAchievement,
  type DashboardDocument,
  type DashboardInsight,
  type DashboardMemo,
  type DashboardNotice,
  type DashboardProject,
  type DashboardTask,
} from "@/types/dashboard"
import type { Notification } from "@/types/inbox"
import { createMemo } from "@/lib/api/memos"
import { apiFetch } from "@/lib/api/client"

export interface DashboardData {
  tasks: DashboardTask[]
  memos: DashboardMemo[]
  achievement: DashboardAchievement
  insight: DashboardInsight | null
  documents: DashboardDocument[]
  projects: DashboardProject[]
  notifications: Notification[]
  daily_reminders: DashboardNotice[]
  operator_announcements: DashboardAnnouncement[]
}

export async function fetchDashboardData(options: { lite?: boolean; announcementsOnly?: boolean } = {}): Promise<DashboardData> {
  const params = new URLSearchParams()
  if (options.announcementsOnly) params.set("announcements_only", "1")
  else if (options.lite) params.set("lite", "1")
  const query = params.size > 0 ? `?${params.toString()}` : ""
  return apiFetch<DashboardData>(`/api/v1/dashboard${query}`, {
    cache: "no-store",
  })
}

export async function storeMemo(text: string, projectId?: string): Promise<void> {
  await createMemo({ memo_text: text, mode: "quick", project_id: projectId })
}

export function getEmptyDashboard(): DashboardData {
  return {
    tasks: [],
    memos: [],
    achievement: emptyAchievement,
    insight: null,
    documents: [],
    projects: [],
    notifications: [],
    daily_reminders: [],
    operator_announcements: [],
  }
}
