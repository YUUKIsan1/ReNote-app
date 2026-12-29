import { isPostsEnabled } from "../launch-flags.ts"

export type ProjectSwitcherBadgeTone = "ready" | "blocked" | "publishable"

export type ProjectSwitcherBadge = {
  key: ProjectSwitcherBadgeTone
  label: string
  count: number
  tone: ProjectSwitcherBadgeTone
}

export type ProjectSwitcherBadgeCounts = {
  ready_task_count?: number | null
  blocked_task_count?: number | null
  ready_to_publish_count?: number | null
}

/** Compact remaining-work badges for Project list / switcher. Zero counts stay quiet. */
export function projectSwitcherBadges(project: ProjectSwitcherBadgeCounts): ProjectSwitcherBadge[] {
  const ready = project.ready_task_count ?? 0
  const blocked = project.blocked_task_count ?? 0
  const publishable = project.ready_to_publish_count ?? 0
  const badges: ProjectSwitcherBadge[] = []

  if (ready > 0) {
    badges.push({ key: "ready", label: "Ready", count: ready, tone: "ready" })
  }
  if (blocked > 0) {
    badges.push({ key: "blocked", label: "Blocked", count: blocked, tone: "blocked" })
  }
  if (isPostsEnabled() && publishable > 0) {
    badges.push({ key: "publishable", label: "公開可", count: publishable, tone: "publishable" })
  }

  return badges
}

export function projectSwitcherBadgeClassName(tone: ProjectSwitcherBadgeTone): string {
  switch (tone) {
    case "ready":
      return "border-status-pending/30 bg-status-pending/10 text-status-pending"
    case "blocked":
      return "border-status-failed/30 bg-status-failed/10 text-status-failed"
    case "publishable":
      return "border-sky-400/30 bg-sky-400/10 text-sky-200"
  }
}

export function projectSwitcherBadgeSummary(project: ProjectSwitcherBadgeCounts): string | null {
  const badges = projectSwitcherBadges(project)
  if (badges.length === 0) return null
  return badges.map((badge) => `${badge.label} ${badge.count}`).join(" · ")
}
