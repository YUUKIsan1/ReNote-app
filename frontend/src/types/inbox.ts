export type NotificationKind =
  | "ai_completed"
  | "ai_suggestion"
  | "revision_done"
  | "streak_updated"
  | "achievement"
  | "mention"
  | "journal_reminder"
  | "event_reminder"
  | "task_reminder"
  | "system"

export interface NotificationCta {
  label: string
  href: string
}

export interface Notification {
  id: string
  kind: NotificationKind
  title: string
  body: string
  created_at: string
  is_read: boolean
  cta?: NotificationCta
}

export type NotificationFilter = "all" | "unread" | "read" | "mention"
