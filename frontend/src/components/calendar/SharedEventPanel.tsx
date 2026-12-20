"use client"

import { EventMemos } from "./CalendarMemos"
import { Check, X } from "lucide-react"
import { meetCandidateLabel } from "@/lib/calendar/meet-create"
import type { CalendarEventItem } from "@/types/calendar"

const DAY_LABEL_FORMATTER = new Intl.DateTimeFormat("ja-JP", {
  month: "long",
  day: "numeric",
  weekday: "short",
})

const TIME_FORMATTER = new Intl.DateTimeFormat("ja-JP", {
  hour: "2-digit",
  minute: "2-digit",
})

function formatTime(iso: string | null) {
  return iso ? TIME_FORMATTER.format(new Date(iso)) : "--:--"
}

export function SharedEventPanel({
  creating,
  error,
  event,
  onChooseSlot,
  onClose,
  onRespond,
}: {
  creating: boolean
  error: string | null
  event: CalendarEventItem
  onChooseSlot?: (startAt: string) => void
  onClose: () => void
  onRespond: (response: "accepted" | "declined") => void
}) {
  const candidates = event.meet_candidates ?? []
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-4 sm:items-center">
      <section className="max-h-[90dvh] w-full max-w-lg overflow-y-auto rounded-lg border border-border-default bg-card p-5 shadow-xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-text-muted">共有された予定</p>
            <h2 className="mt-2 text-lg font-semibold text-text-primary">{event.title}</h2>
          </div>
          <button aria-label="閉じる" className="grid h-9 w-9 place-items-center rounded-md text-text-muted hover:bg-hover" onClick={onClose} type="button">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="mt-5 grid gap-3 text-sm text-text-secondary">
          <p>{`${DAY_LABEL_FORMATTER.format(new Date(event.start_at))} ${formatTime(event.start_at)} - ${formatTime(event.end_at)}`}</p>
          {event.description && <p className="whitespace-pre-wrap leading-6">{event.description}</p>}
          <p>主催: @{event.owner.username ?? "user"}</p>
          {event.participants.length > 0 && <p>参加者: {event.participants.map((person) => `@${person.username ?? "user"}`).join("、")}</p>}
        </div>
        {error && <div className="mt-4 rounded-md border border-status-failed/30 bg-status-failed/10 p-3 text-sm text-status-failed">{error}</div>}
        {candidates.length > 0 && (
          <div className="mt-5">
            <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-text-muted">候補日時</p>
            <ul className="mt-2 flex flex-col gap-2">
              {candidates.map((candidate) => (
                <li className="flex items-center justify-between gap-3" key={candidate}>
                  <span className="text-sm text-text-primary">{meetCandidateLabel(candidate)}</span>
                  {event.participant_response_status && onChooseSlot && <button
                    className="inline-flex h-9 shrink-0 items-center gap-2 rounded-md bg-brand px-3 text-sm font-semibold text-white hover:bg-brand-hover disabled:opacity-50"
                    disabled={creating}
                    onClick={() => onChooseSlot(candidate)}
                    type="button"
                  >
                    <Check className="h-4 w-4" /> この枠で参加
                  </button>}
                </li>
              ))}
            </ul>
          </div>
        )}
        <EventMemos event={event} />
        {event.participant_response_status && <div className="mt-5 flex justify-end gap-2">
          <button className="inline-flex h-10 items-center gap-2 rounded-md border border-border-default px-4 text-sm font-semibold text-text-secondary hover:bg-hover disabled:opacity-50" disabled={creating || event.participant_response_status === "declined"} onClick={() => onRespond("declined")} type="button">
            <X className="h-4 w-4" /> 辞退
          </button>
          {candidates.length === 0 && (
            <button className="inline-flex h-10 items-center gap-2 rounded-md bg-brand px-4 text-sm font-semibold text-white hover:bg-brand-hover disabled:opacity-50" disabled={creating || event.participant_response_status === "accepted"} onClick={() => onRespond("accepted")} type="button">
              <Check className="h-4 w-4" /> 参加する
            </button>
          )}
        </div>}
      </section>
    </div>
  )
}
