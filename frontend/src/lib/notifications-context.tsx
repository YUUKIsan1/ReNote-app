"use client"

import { createContext, useCallback, useEffect, useMemo, useState, type ReactNode } from "react"
import { usePathname } from "next/navigation"
import {
  deleteNotification,
  fetchNotifications,
  markAllNotificationsRead,
  updateNotificationReadState,
} from "@/lib/api/notifications"
import { createSupabaseBrowserClient } from "@/lib/supabase/client"
import type { Notification } from "@/types/inbox"

export interface NotificationsContextValue {
  notifications: Notification[]
  unreadCount: number
  markAsRead: (id: string) => void
  markAllAsRead: () => void
  markAsUnread: (id: string) => void
  remove: (id: string) => void
}

export const NotificationsContext = createContext<NotificationsContextValue | null>(null)

export function NotificationsProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname()
  const [notifications, setNotifications] = useState<Notification[]>([])
  const isInbox = pathname.startsWith("/inbox")

  useEffect(() => {
    let active = true
    let idleId = 0
    let timeoutId = 0

    async function loadNotifications() {
      const supabase = createSupabaseBrowserClient()
      const { data: { session } } = await supabase.auth.getSession()
      if (!session) return

      const { data: { user }, error } = await supabase.auth.getUser()
      if (error || !user) return

      try {
        const data = await fetchNotifications()
        if (active) setNotifications(data)
      } catch (fetchError: unknown) {
        console.warn("[notifications] failed to fetch notifications", fetchError)
      }
    }

    function startLoad() {
      void loadNotifications()
    }

    if (isInbox) {
      startLoad()
    } else if (typeof window.requestIdleCallback === "function") {
      idleId = window.requestIdleCallback(startLoad, { timeout: 1500 })
    } else {
      timeoutId = window.setTimeout(startLoad, 1)
    }

    return () => {
      active = false
      if (idleId) window.cancelIdleCallback(idleId)
      if (timeoutId) window.clearTimeout(timeoutId)
    }
  }, [isInbox])

  const markAsRead = useCallback((id: string) => {
    setNotifications((prev) =>
      prev.map((n) => (n.id === id ? { ...n, is_read: true } : n)),
    )
    void updateNotificationReadState(id, true)
  }, [])

  const markAllAsRead = useCallback(() => {
    setNotifications((prev) => prev.map((n) => ({ ...n, is_read: true })))
    void markAllNotificationsRead()
  }, [])

  const markAsUnread = useCallback((id: string) => {
    setNotifications((prev) =>
      prev.map((n) => (n.id === id ? { ...n, is_read: false } : n)),
    )
    void updateNotificationReadState(id, false)
  }, [])

  const remove = useCallback((id: string) => {
    setNotifications((prev) => prev.filter((n) => n.id !== id))
    void deleteNotification(id)
  }, [])

  const unreadCount = useMemo(
    () => notifications.filter((n) => !n.is_read).length,
    [notifications],
  )

  const value = useMemo<NotificationsContextValue>(
    () => ({ notifications, unreadCount, markAsRead, markAllAsRead, markAsUnread, remove }),
    [notifications, unreadCount, markAsRead, markAllAsRead, markAsUnread, remove],
  )

  return (
    <NotificationsContext.Provider value={value}>{children}</NotificationsContext.Provider>
  )
}
