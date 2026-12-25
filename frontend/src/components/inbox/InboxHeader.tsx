"use client"

import { CheckCheck } from "lucide-react"
import { useNotifications } from "@/hooks/useNotifications"

export function InboxHeader() {
  const { unreadCount, markAllAsRead } = useNotifications()
  const disabled = unreadCount === 0

  return (
    <header className="flex items-start justify-between gap-4">
      <div>
        <h1 className="text-xl font-bold text-text-primary">通知</h1>
        <p className="mt-1 text-sm text-text-secondary">
          リマインドやアプリ内のお知らせを確認できます
        </p>
      </div>
      <button
        type="button"
        onClick={markAllAsRead}
        disabled={disabled}
        className="action-secondary shrink-0 action-compact"
      >
        <CheckCheck aria-hidden="true" className="h-4 w-4" />
        すべて既読にする
      </button>
    </header>
  )
}
