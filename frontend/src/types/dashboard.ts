export interface DashboardTask {
  id: string
  title: string
  status: "pending" | "in_progress" | "waiting_approval" | "approved" | "revising" | "failed"
  delegation_type: "research" | "draft" | "code" | "review" | "other"
  time_budget_minutes: number
  scheduled_at: string | null
  created_at: string
  approved_at: string | null
  source_memo: string
  objective: string
  expected_output: string
  ai_plan: string[]
  checklist: string[]
}

export interface DashboardMemo {
  protection_enabled?: boolean
  locked?: boolean
  unlocked_until?: number
  protection_label?: string
  id: string
  memo_text: string
  status: "pending" | "suggested" | "accepted" | "dismissed" | "stored"
  created_at: string
  project_name: string | null
  ai_suggestion: {
    suggested_title: string
    suggested_delegation_type: string
    suggested_time_budget: number
    proposal_text: string
  } | null
}

export interface DashboardInsight {
  text: string
}

export interface DashboardNotice {
  id: string
  title: string
  body: string
  href: string
}

export interface DashboardAnnouncement extends Omit<DashboardNotice, "href"> {
  href?: string
  published_at?: string
}

export interface DashboardDocument {
  id: string
  title: string
  type: "research" | "draft" | "code" | "review"
  generated_at: string
  source_task_id: string | null
  excerpt: string
}

export interface DashboardProject {
  id: string
  name: string
  description: string
  active_task_count: number
  awaiting_approval_count: number
  last_activity_at: string
}

/** total = approved + waiting_approval + in_progress (deleted/dismissed は除外) */
export interface AchievementStats {
  approved: number
  total: number
  savedMinutes: number
  focusMinutes: number
  inProgress: number
  awaitingApproval: number
}

export interface DashboardAchievement {
  day: AchievementStats
  week: AchievementStats
  month: AchievementStats
}

export const emptyAchievement: DashboardAchievement = {
  day: { approved: 0, total: 0, savedMinutes: 0, focusMinutes: 0, inProgress: 0, awaitingApproval: 0 },
  week: { approved: 0, total: 0, savedMinutes: 0, focusMinutes: 0, inProgress: 0, awaitingApproval: 0 },
  month: { approved: 0, total: 0, savedMinutes: 0, focusMinutes: 0, inProgress: 0, awaitingApproval: 0 },
}
