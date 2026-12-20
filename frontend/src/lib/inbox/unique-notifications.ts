import type { Notification } from "../../types/inbox"

export const HOME_TODAYS_ACTION_KINDS = new Set<Notification["kind"]>(["journal_reminder"])

function notificationDay(createdAt: string): string {
  return createdAt.slice(0, 10)
}

export function uniqueInboxNotifications(notifications: Notification[]): Notification[] {
  const seenIds = new Set<string>()
  const seenFingerprint = new Set<string>()
  const unique: Notification[] = []

  for (const notification of notifications) {
    if (seenIds.has(notification.id)) continue
    seenIds.add(notification.id)

    const fingerprint = [
      notification.kind,
      notification.title,
      notification.body,
      notificationDay(notification.created_at),
    ].join("\u0000")
    if (seenFingerprint.has(fingerprint)) continue
    seenFingerprint.add(fingerprint)
    unique.push(notification)
  }

  return unique
}

export function inboxNotificationsForList(notifications: Notification[]): Notification[] {
  return uniqueInboxNotifications(notifications).filter(
    (notification) => !HOME_TODAYS_ACTION_KINDS.has(notification.kind),
  )
}
