"use client"

import { CalendarDays, X } from "lucide-react"
import { googleCalendarEventDateLabel } from "@/lib/google-calendar/event-detail"
import type { CalendarEventItem } from "@/types/calendar"

export function GoogleCalendarEventPanel({
  event,
  onClose,
}: {
  event: CalendarEventItem
  onClose: () => void
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-4 sm:items-center">
      <section
        aria-labelledby="google-calendar-event-title"
        aria-modal="true"
        className="w-full max-w-lg rounded-lg border border-border-default bg-card p-5 shadow-xl"
        onKeyDown={(keyboardEvent) => {
          if (keyboardEvent.key === "Escape") onClose()
        }}
        role="dialog"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-sky-600 dark:text-sky-400">
              <CalendarDays aria-hidden className="h-4 w-4" />
              Google カレンダー
            </p>
            <h2 className="mt-2 text-lg font-semibold text-text-primary" id="google-calendar-event-title">
              {event.title}
            </h2>
          </div>
          <button
            aria-label="閉じる"
            autoFocus
            className="grid h-9 w-9 place-items-center rounded-md text-text-muted transition-colors hover:bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
            onClick={onClose}
            type="button"
          >
            <X aria-hidden className="h-4 w-4" />
          </button>
        </div>
        <div className="mt-5 grid gap-3 text-sm text-text-secondary">
          <p>{googleCalendarEventDateLabel(event.start_at, event.end_at)}</p>
          {event.description ? (
            <p className="whitespace-pre-wrap leading-6">{event.description}</p>
          ) : null}
          <p className="rounded-md bg-sky-50 px-3 py-2 text-xs leading-5 text-sky-800 dark:bg-sky-950/40 dark:text-sky-200">
            Google カレンダーの予定です。編集はGoogle カレンダーで行ってください。
          </p>
        </div>
      </section>
    </div>
  )
}
