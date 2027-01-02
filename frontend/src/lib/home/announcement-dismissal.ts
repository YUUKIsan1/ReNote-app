const DISMISSED_OPERATOR_ANNOUNCEMENT_KEY = "renote.home.dismissed-operator-announcement"

type AnnouncementStorage = Pick<Storage, "getItem" | "setItem">

export function readDismissedOperatorAnnouncement(storage: AnnouncementStorage): string | null {
  try {
    const value = storage.getItem(DISMISSED_OPERATOR_ANNOUNCEMENT_KEY)?.trim()
    return value || null
  } catch {
    return null
  }
}

export function dismissOperatorAnnouncement(
  announcementId: string,
  storage: AnnouncementStorage,
): void {
  try {
    storage.setItem(DISMISSED_OPERATOR_ANNOUNCEMENT_KEY, announcementId)
  } catch {
    // The current session can still hide the announcement when storage is unavailable.
  }
}

export function visibleOperatorAnnouncement<T extends { id: string }>(
  announcement: T | null,
  dismissedAnnouncementId: string | null | undefined,
): T | null {
  if (dismissedAnnouncementId === undefined) return null
  if (announcement?.id === dismissedAnnouncementId) return null
  return announcement
}

export function formatAnnouncementDate(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value

  return new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    dateStyle: "long",
    timeStyle: "short",
  }).format(date)
}
