"use client"

import Link from "next/link"
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react"
import { MoreHorizontal, RotateCcw, Trash2 } from "lucide-react"
import { useNotifications } from "@/hooks/useNotifications"
import { getRelativeTime } from "@/lib/time"
import type { Notification } from "@/types/inbox"
import { KIND_META } from "./kind-meta"

export function NotificationItem({ notification }: { notification: Notification }) {
  const { markAsRead, markAsUnread, remove } = useNotifications()
  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)
  const meta = KIND_META[notification.kind]
  const Icon = meta.icon

  const handleClick = () => {
    if (!notification.is_read) markAsRead(notification.id)
  }

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLLIElement>) => {
    if (event.target !== event.currentTarget) return
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault()
      handleClick()
    }
  }

  const stopAndClose = (fn: () => void) => (event: ReactMouseEvent) => {
    event.stopPropagation()
    fn()
    setMenuOpen(false)
  }

  useEffect(() => {
    if (!menuOpen) return
    const handleOutside = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setMenuOpen(false)
      }
    }
    document.addEventListener("mousedown", handleOutside)
    return () => document.removeEventListener("mousedown", handleOutside)
  }, [menuOpen])

  return (
    <li
      role="button"
      tabIndex={0}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      className="group relative flex cursor-pointer items-start gap-3 rounded-lg border border-border-default bg-card p-4 transition-colors duration-200 hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
    >
      {!notification.is_read && (
        <>
          <span
            aria-hidden="true"
            className="absolute bottom-3 left-0 top-3 w-0.5 rounded-r bg-brand"
          />
          <span className="sr-only">未読</span>
        </>
      )}

      <span className="grid h-10 w-10 shrink-0 place-items-center rounded-md bg-secondary text-text-secondary">
        <Icon aria-hidden="true" className="h-4 w-4" />
      </span>

      <div className="min-w-0 flex-1">
        <p
          className={`truncate text-[15px] text-text-primary ${
            notification.is_read ? "font-medium" : "font-semibold"
          }`}
        >
          {notification.title}
        </p>
        <p className="mt-0.5 truncate text-[13px] text-text-secondary">{notification.body}</p>
      </div>

      <div className="flex shrink-0 flex-col items-end gap-2">
        <div className="flex items-center gap-2">
          <time suppressHydrationWarning className="text-xs text-text-muted">
            {getRelativeTime(notification.created_at)}
          </time>
          <div ref={menuRef} className="relative">
            <button
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              aria-label="通知メニュー"
              type="button"
              onClick={(event) => {
                event.stopPropagation()
                setMenuOpen((v) => !v)
              }}
              className="grid h-11 w-11 place-items-center rounded text-text-muted md:h-7 md:w-7 opacity-0 transition-opacity hover:bg-hover hover:text-text-primary focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 group-hover:opacity-100"
            >
              <MoreHorizontal aria-hidden="true" className="h-4 w-4" />
            </button>
            {menuOpen && (
              <div
                role="menu"
                onClick={(event) => event.stopPropagation()}
                className="absolute right-0 top-8 z-10 w-44 overflow-hidden rounded-md border border-border-default bg-card shadow-md"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={stopAndClose(() =>
                    notification.is_read
                      ? markAsUnread(notification.id)
                      : markAsRead(notification.id),
                  )}
                  className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-text-primary transition-colors hover:bg-hover"
                >
                  <RotateCcw aria-hidden="true" className="h-3.5 w-3.5 text-text-muted" />
                  {notification.is_read ? "未読に戻す" : "既読にする"}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={stopAndClose(() => remove(notification.id))}
                  className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-text-primary transition-colors hover:bg-hover"
                >
                  <Trash2 aria-hidden="true" className="h-3.5 w-3.5 text-text-muted" />
                  削除する
                </button>
              </div>
            )}
          </div>
        </div>
        {notification.cta && (
          <Link
            href={notification.cta.href}
            onClick={(event) => event.stopPropagation()}
            className="text-xs font-medium text-brand transition-colors hover:text-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
          >
            {notification.cta.label} →
          </Link>
        )}
      </div>
    </li>
  )
}
