"use client"

import type { NotificationFilter } from "@/types/inbox"

interface FilterOption {
  value: NotificationFilter
  label: string
  count: number
}

export function InboxFilters({
  current,
  onChange,
  counts,
}: {
  current: NotificationFilter
  onChange: (value: NotificationFilter) => void
  counts: Record<NotificationFilter, number>
}) {
  const options: FilterOption[] = [
    { value: "all", label: "すべて", count: counts.all },
    { value: "unread", label: "未読", count: counts.unread },
    { value: "read", label: "既読", count: counts.read },
    { value: "mention", label: "メンション", count: counts.mention },
  ]

  return (
    <div className="flex flex-wrap items-center gap-2">
      {options.map(({ value, label, count }) => {
        const active = current === value
        return (
          <button
            key={value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(value)}
            className={`inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 ${
              active
                ? "bg-brand text-brand-foreground"
                : "border border-border-default bg-card text-text-secondary hover:bg-hover hover:text-text-primary"
            }`}
          >
            {label}
            <span
              className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${
                active ? "bg-white/15 text-white" : "bg-hover text-text-muted"
              }`}
            >
              {count}
            </span>
          </button>
        )
      })}
    </div>
  )
}
