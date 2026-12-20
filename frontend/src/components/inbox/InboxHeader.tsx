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
        className="inline-flex h-9 shrink-0 items-center gap-2 rounded-md border border-border-default bg-card px-3 text-xs font-medium text-text-primary transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-card"
      >
        <CheckCheck aria-hidden="true" className="h-4 w-4" />
        すべて既読にする
      </button>
    </header>
  )
}
