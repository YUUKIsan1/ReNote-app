"use client"

import { useMemo } from "react"
import { getTimeBucket, TIME_BUCKET_LABEL, TIME_BUCKET_ORDER, type TimeBucket } from "@/lib/time"
import type { Notification } from "@/types/inbox"
import { NotificationItem } from "./NotificationItem"

export function InboxList({ notifications }: { notifications: Notification[] }) {
  const grouped = useMemo(() => {
    const map: Record<TimeBucket, Notification[]> = {
      today: [],
      yesterday: [],
      this_week: [],
      earlier: [],
    }
    for (const n of notifications) {
      map[getTimeBucket(n.created_at)].push(n)
    }
    return map
  }, [notifications])

  return (
    <div className="space-y-8">
      {TIME_BUCKET_ORDER.map((bucket) => {
        const items = grouped[bucket]
        if (items.length === 0) return null
        return (
          <section key={bucket} className="space-y-3">
            <h2 className="px-1 text-[11px] font-semibold uppercase tracking-[0.18em] text-text-muted">
              {TIME_BUCKET_LABEL[bucket]}
            </h2>
            <ul className="space-y-2">
              {items.map((n) => (
                <NotificationItem key={n.id} notification={n} />
              ))}
            </ul>
          </section>
        )
      })}
    </div>
  )
}
