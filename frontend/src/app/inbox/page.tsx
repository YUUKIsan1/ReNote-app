"use client"

import { useMemo, useState } from "react"
import { useNotifications } from "@/hooks/useNotifications"
import { InboxEmpty } from "@/components/inbox/InboxEmpty"
import { InboxFilters } from "@/components/inbox/InboxFilters"
import { InboxHeader } from "@/components/inbox/InboxHeader"
import { InboxList } from "@/components/inbox/InboxList"
import { inboxNotificationsForList } from "@/lib/inbox/unique-notifications"
import type { NotificationFilter } from "@/types/inbox"

export default function InboxPage() {
  const { notifications } = useNotifications()
  const [filter, setFilter] = useState<NotificationFilter>("all")
  const listed = useMemo(() => inboxNotificationsForList(notifications), [notifications])

  const counts = useMemo(() => {
    const initial: Record<NotificationFilter, number> = {
      all: 0,
      unread: 0,
      read: 0,
      mention: 0,
    }
    for (const n of listed) {
      initial.all += 1
      if (!n.is_read) initial.unread += 1
      if (n.is_read) initial.read += 1
      if (n.kind === "mention") initial.mention += 1
    }
    return initial
  }, [listed])

  const filtered = useMemo(() => {
    return listed.filter((n) => {
      if (filter === "all") return true
      if (filter === "unread") return !n.is_read
      if (filter === "read") return n.is_read
      return n.kind === "mention"
    })
  }, [listed, filter])

  const emptyTitle =
    filter === "unread"
      ? "未読はありません。整っています。"
      : filter === "read"
        ? "既読の通知はありません。"
        : filter === "mention"
          ? "メンションはありません。"
      : listed.length === 0
        ? "通知はまだありません。"
        : "条件に合う通知はありません。"

  return (
    <div className="mx-auto max-w-3xl px-6 py-8">
      <InboxHeader />
      <div className="mt-6">
        <InboxFilters current={filter} onChange={setFilter} counts={counts} />
      </div>
      <div className="mt-6">
        {filtered.length === 0 ? (
          <InboxEmpty title={emptyTitle} />
        ) : (
          <InboxList notifications={filtered} />
        )}
      </div>
    </div>
  )
}
