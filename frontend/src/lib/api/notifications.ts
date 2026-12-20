import { apiFetch } from "@/lib/api/client"
import type { Notification } from "@/types/inbox"

export async function fetchNotifications(): Promise<Notification[]> {
  const data = await apiFetch<{ notifications: Notification[] }>("/api/v1/notifications", {
    cache: "no-store",
  })

  return data.notifications
}

export async function updateNotificationReadState(id: string, isRead: boolean): Promise<void> {
  await apiFetch<void>(`/api/v1/notifications/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ notification: { is_read: isRead } }),
  })
}

export async function markAllNotificationsRead(): Promise<void> {
  await apiFetch<void>("/api/v1/notifications/mark_all_read", {
    method: "PATCH",
  })
}

export async function deleteNotification(id: string): Promise<void> {
  await apiFetch<void>(`/api/v1/notifications/${id}`, {
    method: "DELETE",
  })
}
