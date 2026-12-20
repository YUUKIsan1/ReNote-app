"use client"

import { EventRegistrationSettings } from "./EventRegistrationSettings"
import { EventMemos } from "./CalendarMemos"
import { useState } from "react"
import { Check, Plus, Tag, X } from "lucide-react"
import { createCalendarList } from "@/lib/api/calendar"
import {
  CALENDAR_LABEL_COLORS,
  calendarLabelColorClasses,
  type CalendarLabelColor,
} from "@/lib/calendar-label-colors"
import { MeetParticipantPicker } from "@/components/calendar/MeetParticipantPicker"
import { meetCandidateLabel } from "@/lib/calendar/meet-create"
import type { CalendarEventItem, CalendarList, CalendarParticipantResponseStatus } from "@/types/calendar"
import type { Person } from "@/types/people"

export interface EditingEventState {
  event: CalendarEventItem
  title: string
  description: string
  startAt: string
  endAt: string
  calendarListId: string
  participants: Person[]
}

export function dateTimeInputValue(iso: string) {
  const date = new Date(iso)
  const pad = (value: number) => String(value).padStart(2, "0")
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`
}

function LabelPicker({
  allowCreate = false,
  lists,
  selectedId,
  onCreated,
  onSelect,
}: {
  allowCreate?: boolean
  lists: CalendarList[]
  selectedId: string
  onCreated?: (list: CalendarList) => void
  onSelect: (id: string) => void
}) {
  const [creatingLabel, setCreatingLabel] = useState(false)
  const [name, setName] = useState("")
  const [color, setColor] = useState<CalendarLabelColor>("indigo")
  const [submitting, setSubmitting] = useState(false)
  const [localError, setLocalError] = useState<string | null>(null)

  async function handleCreate() {
    const trimmed = name.trim()
    if (!trimmed || submitting) return
    setSubmitting(true)
    setLocalError(null)
    try {
      const list = await createCalendarList({ name: trimmed, color, visible: true })
      setName("")
      setColor("indigo")
      setCreatingLabel(false)
      onCreated?.(list)
      onSelect(list.id)
    } catch (reason: unknown) {
      setLocalError(reason instanceof Error ? reason.message : "ラベルを作成できませんでした")
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="grid gap-2">
      <p className="flex items-center gap-2 text-sm font-semibold text-text-primary">
        <Tag className="h-4 w-4 text-brand" />
        予定ラベル
      </p>
      <div className="grid gap-2">
        {lists.map((list) => {
          const selected = list.id === selectedId
          const colors = calendarLabelColorClasses(list.color)

          return (
            <button
              aria-pressed={selected}
              className={`flex items-center justify-between gap-3 rounded-md border px-3 py-2 text-left text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 ${
                selected
                  ? "border-brand/50 bg-brand-muted text-brand"
                  : "border-border-default bg-primary text-text-secondary hover:bg-hover"
              }`}
              key={list.id}
              onClick={() => onSelect(list.id)}
              type="button"
            >
              <span className="inline-flex min-w-0 items-center gap-2">
                <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${colors.dot}`} />
                <span className="truncate">{list.name}</span>
                {list.shared && <span className="shrink-0 text-xs text-brand">共有中</span>}
              </span>
              {selected ? <Check className="h-4 w-4 shrink-0" /> : null}
            </button>
          )
        })}
      </div>

      {allowCreate && !creatingLabel && (
        <button
          className="inline-flex h-10 items-center justify-center gap-2 rounded-md border border-dashed border-border-default text-sm font-semibold text-text-secondary transition-colors hover:border-brand/40 hover:bg-hover hover:text-text-primary"
          onClick={() => {
            setCreatingLabel(true)
            setLocalError(null)
          }}
          type="button"
        >
          <Plus className="h-4 w-4" />
          予定ラベルを追加
        </button>
      )}

      {allowCreate && creatingLabel && (
        <div className="grid gap-3 rounded-md border border-border-default bg-primary p-3">
          <label className="grid gap-2">
            <span className="text-sm font-semibold text-text-primary">新しいラベル</span>
            <input
              autoFocus
              className="h-10 rounded-md border border-border-default bg-card px-3 text-sm text-text-primary outline-none focus:border-brand focus:ring-2 focus:ring-brand/40"
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault()
                  void handleCreate()
                }
              }}
              placeholder="例: 会議"
              value={name}
            />
          </label>
          <div className="grid gap-2">
            <span className="text-sm font-semibold text-text-primary">色</span>
            <div className="flex flex-wrap gap-2">
              {CALENDAR_LABEL_COLORS.map((option) => {
                const colors = calendarLabelColorClasses(option)
                const selected = color === option
                return (
                  <button
                    aria-label={`ラベル色 ${option}`}
                    aria-pressed={selected}
                    className={`grid h-8 w-8 place-items-center rounded-full border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 ${
                      selected ? "border-brand ring-2 ring-brand/30" : "border-border-default"
                    }`}
                    key={option}
                    onClick={() => setColor(option)}
                    type="button"
                  >
                    <span className={`h-4 w-4 rounded-full ${colors.dot}`} />
                  </button>
                )
              })}
            </div>
          </div>
          {localError && <p className="text-sm text-status-failed">{localError}</p>}
          <div className="flex justify-end gap-2">
            <button
              className="h-9 rounded-md px-3 text-sm font-semibold text-text-secondary hover:bg-hover"
              onClick={() => {
                setCreatingLabel(false)
                setName("")
                setLocalError(null)
              }}
              type="button"
            >
              キャンセル
            </button>
            <button
              className="inline-flex h-9 items-center gap-2 rounded-md bg-brand px-3 text-sm font-semibold text-white hover:bg-brand-hover disabled:opacity-50"
              disabled={!name.trim() || submitting}
              onClick={() => void handleCreate()}
              type="button"
            >
              {submitting ? "作成中…" : "作成"}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

function participantStatusLabel(status?: CalendarParticipantResponseStatus) {
  if (status === "accepted") return "参加"
  if (status === "declined") return "辞退"
  if (status === "needs_action") return "未回答"
  return null
}

export function EditEventPanel({
  editingEvent,
  creating,
  error,
  lists,
  suggestions = [],
  onChange,
  onChooseSlot,
  onClose,
  onCreatedLabel,
  onSubmit,
}: {
  editingEvent: EditingEventState
  creating: boolean
  error: string | null
  lists: CalendarList[]
  suggestions?: Person[]
  onChange: (event: EditingEventState) => void
  onChooseSlot?: (startAt: string) => void
  onClose: () => void
  onCreatedLabel: (list: CalendarList) => void
  onSubmit: () => void
}) {
  const meetCandidates = editingEvent.event.meet_candidates ?? []
  const participantStatusById = new Map(
    editingEvent.event.participants.map((person) => [person.id, person.response_status]),
  )
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-4 sm:items-center">
      <section className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-lg border border-border-default bg-card p-5 shadow-xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-text-muted">
              予定の編集
            </p>
            <h2 className="mt-2 text-lg font-semibold text-text-primary">予定を編集</h2>
          </div>
          <button
            aria-label="閉じる"
            className="grid h-9 w-9 place-items-center rounded-md text-text-muted transition-colors hover:bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
            onClick={onClose}
            type="button"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {error && (
          <div className="mt-4 rounded-md border border-status-failed/30 bg-status-failed/10 p-3 text-sm text-status-failed">
            {error}
          </div>
        )}

        <div className="mt-5 grid gap-4">
          <LabelPicker
            allowCreate
            lists={lists}
            onCreated={onCreatedLabel}
            onSelect={(id) => onChange({ ...editingEvent, calendarListId: id })}
            selectedId={editingEvent.calendarListId}
          />
          <label className="grid gap-2">
            <span className="text-sm font-semibold text-text-primary">タイトル</span>
            <input
              className="h-10 rounded-md border border-border-default bg-primary px-3 text-sm text-text-primary outline-none focus:border-brand focus:ring-2 focus:ring-brand/40"
              onChange={(event) => onChange({ ...editingEvent, title: event.target.value })}
              value={editingEvent.title}
            />
          </label>
          <label className="grid gap-2">
            <span className="text-sm font-semibold text-text-primary">説明</span>
            <textarea
              className="min-h-24 rounded-md border border-border-default bg-primary px-3 py-2 text-sm text-text-primary outline-none focus:border-brand focus:ring-2 focus:ring-brand/40"
              onChange={(event) =>
                onChange({ ...editingEvent, description: event.target.value })
              }
              value={editingEvent.description}
            />
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-2">
              <span className="text-sm font-semibold text-text-primary">開始</span>
              <input
                className="h-10 rounded-md border border-border-default bg-primary px-3 text-sm text-text-primary outline-none focus:border-brand focus:ring-2 focus:ring-brand/40"
                onChange={(event) => onChange({ ...editingEvent, startAt: event.target.value })}
                step={300}
                type="datetime-local"
                value={editingEvent.startAt}
              />
            </label>
            <label className="grid gap-2">
              <span className="text-sm font-semibold text-text-primary">終了</span>
              <input
                className="h-10 rounded-md border border-border-default bg-primary px-3 text-sm text-text-primary outline-none focus:border-brand focus:ring-2 focus:ring-brand/40"
                onChange={(event) => onChange({ ...editingEvent, endAt: event.target.value })}
                step={300}
                type="datetime-local"
                value={editingEvent.endAt}
              />
            </label>
          </div>
          {meetCandidates.length > 0 && onChooseSlot && (
            <div className="grid gap-2">
              <p className="text-sm font-semibold text-text-primary">候補日時</p>
              <p className="text-xs text-text-muted">この枠で確定すると予定の日時がその枠に変わります。</p>
              <ul className="flex flex-col gap-2">
                {meetCandidates.map((candidate) => (
                  <li className="flex items-center justify-between gap-3" key={candidate}>
                    <span className="text-sm text-text-primary">{meetCandidateLabel(candidate)}</span>
                    <button
                      className="inline-flex h-9 shrink-0 items-center gap-2 rounded-md border border-border-default px-3 text-sm font-semibold text-text-secondary transition-colors hover:bg-hover hover:text-text-primary disabled:opacity-50"
                      disabled={creating}
                      onClick={() => onChooseSlot(candidate)}
                      type="button"
                    >
                      <Check className="h-4 w-4" /> この枠で確定
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="grid gap-2">
            <p className="text-sm font-semibold text-text-primary">参加者</p>
            <p className="text-xs text-text-muted">
              追加した相手の通知にこの予定への招待が届きます。
            </p>
            <MeetParticipantPicker
              onChange={(people) => onChange({ ...editingEvent, participants: people })}
              selectedIds={editingEvent.participants.map((person) => person.id)}
              selectedPeople={editingEvent.participants}
              statusFor={(id) => participantStatusLabel(participantStatusById.get(id))}
              suggestions={suggestions}
            />
          </div>
        </div>

        {editingEvent.event.can_edit && editingEvent.event.can_manage_registration && (
          <EventRegistrationSettings key={editingEvent.event.id} id={editingEvent.event.id} />
        )}
        <EventMemos event={editingEvent.event} />
        <div className="mt-5 flex justify-end gap-2">
          <button
            className="h-10 rounded-md border border-border-default px-4 text-sm font-semibold text-text-secondary transition-colors hover:bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
            onClick={onClose}
            type="button"
          >
            キャンセル
          </button>
          <button
            className="h-10 rounded-md bg-brand px-4 text-sm font-semibold text-white transition-colors hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 disabled:opacity-50"
            disabled={creating}
            onClick={onSubmit}
            type="button"
          >
            保存
          </button>
        </div>
      </section>
    </div>
  )
}
