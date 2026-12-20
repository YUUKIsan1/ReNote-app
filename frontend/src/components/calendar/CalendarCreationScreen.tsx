"use client"

import Link from "next/link"
import { useRouter } from "next/navigation"
import { useEffect, useMemo, useState } from "react"
import type { ReactNode } from "react"
import { ChevronDown, ChevronLeft, Video, X } from "lucide-react"
import { createCalendarEvent, fetchCalendar } from "@/lib/api/calendar"
import { userFacingApiError } from "@/lib/api/client"
import { CalendarLabelSelector } from "@/components/calendar/CalendarLabelSelector"
import { MeetParticipantPicker } from "@/components/calendar/MeetParticipantPicker"
import { normalizeEventDate } from "@/lib/calendar/dates"
import {
  DEFAULT_EVENT_DURATION_MINUTES,
  DEFAULT_EVENT_START_TIME,
  EVENT_DURATION_OPTIONS,
  calendarFetchRange,
  canCreateEvent,
  canCreateMeet,
  eventEndAt,
  eventRangeLabel,
  eventStartAt,
} from "@/lib/calendar/event-create"
import {
  MEET_EVENT_TITLE,
  addMeetCandidate,
  meetCandidateStarts,
  meetEventDescription,
  removeMeetCandidate,
} from "@/lib/calendar/meet-create"
import type { CalendarData } from "@/types/calendar"
import type { Person } from "@/types/people"

function ScheduleScreenHeader({ date }: { date: string }) {
  return (
    <header className="flex items-center gap-3 border-b border-border-default pb-5">
      <Link
        aria-label="カレンダーへ戻る"
        className="grid h-10 w-10 shrink-0 place-items-center rounded-md border border-border-default text-text-secondary transition-colors hover:bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
        href={`/calendar?date=${date}`}
      >
        <ChevronLeft aria-hidden className="h-4 w-4" />
      </Link>
      <h1 className="text-xl font-semibold text-text-primary">予定を作成</h1>
    </header>
  )
}

function ScreenHeader({
  date,
  description,
  icon,
  title,
}: {
  date: string
  description: string
  icon: ReactNode
  title: string
}) {
  return (
    <header className="flex items-start gap-4 border-b border-border-default pb-5">
      <Link
        aria-label="カレンダーへ戻る"
        className="grid h-10 w-10 shrink-0 place-items-center rounded-md border border-border-default text-text-secondary transition-colors hover:bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
        href={`/calendar?date=${date}`}
      >
        <ChevronLeft aria-hidden className="h-4 w-4" />
      </Link>
      <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-brand text-brand-foreground">
        {icon}
      </span>
      <div>
        <h1 className="text-xl font-semibold text-text-primary">{title}</h1>
        <p className="mt-1 text-sm text-text-muted">{description}</p>
      </div>
    </header>
  )
}

function useCalendarCreation(date: string) {
  const [data, setData] = useState<CalendarData | null>(null)
  const [selectedLabelId, setSelectedLabelId] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    fetchCalendar(calendarFetchRange(date))
      .then((next) => {
        if (!active) return
        setData(next)
        setSelectedLabelId((current) => {
          if (current && next.lists.some((list) => list.id === current)) return current
          return next.lists[0]?.id ?? null
        })
      })
      .catch((reason: unknown) => {
        if (active) {
          setError(userFacingApiError(reason, "カレンダーを読み込めませんでした"))
        }
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [date])

  return { data, error, loading, selectedLabelId, setData, setError, setSelectedLabelId }
}

export function ScheduleCreationScreen({ initialDate }: { initialDate?: string }) {
  const router = useRouter()
  const fallbackDate = useMemo(() => normalizeEventDate(initialDate), [initialDate])
  const [date, setDate] = useState(fallbackDate)
  const { data, error, loading, selectedLabelId, setData, setError, setSelectedLabelId } =
    useCalendarCreation(date)
  const [title, setTitle] = useState("")
  const [description, setDescription] = useState("")
  const [startTime, setStartTime] = useState(DEFAULT_EVENT_START_TIME)
  const [duration, setDuration] = useState(DEFAULT_EVENT_DURATION_MINUTES)
  const [timeOpen, setTimeOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const canSave = canCreateEvent({
    title,
    labelId: selectedLabelId,
    date,
    startTime,
  })
  const rangeLabel = eventRangeLabel(date, startTime, duration)

  async function save() {
    const start = eventStartAt(date, startTime)
    if (!canSave || !selectedLabelId || saving) return
    setSaving(true)
    setError(null)
    try {
      const result = await createCalendarEvent({
        calendar_list_id: selectedLabelId,
        title: title.trim(),
        description: description.trim(),
        start_at: start.toISOString(),
        end_at: eventEndAt(start, duration).toISOString(),
        participant_user_ids: [],
      })
      if (result.google_sync_error) {
        setError(`予定は作成しましたが Google カレンダーへの反映に失敗しました: ${result.google_sync_error}`)
        return
      }
      router.push(`/calendar?date=${date}`)
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : "予定を作成できませんでした")
    } finally {
      setSaving(false)
    }
  }

  return (
    <main className="mx-auto w-full max-w-3xl px-5 py-6 md:px-8">
      <ScheduleScreenHeader date={date} />
      {error ? (
        <p className="mt-5 rounded-md border border-status-failed/30 bg-status-failed/10 p-3 text-sm text-status-failed">
          {error}
        </p>
      ) : null}
      {loading ? (
        <div className="mt-5 h-48 rounded-lg border border-border-default bg-card" />
      ) : (
        <form
          className="mt-5 grid gap-5"
          onSubmit={(event) => {
            event.preventDefault()
            void save()
          }}
        >
          <section className="rounded-lg border border-border-default bg-card p-5">
            <div className="grid gap-4">
              <label className="grid gap-2">
                <span className="text-sm font-semibold text-text-secondary">タイトル</span>
                <input
                  autoFocus
                  className="h-10 rounded-md border border-border-default bg-primary px-3 text-sm text-text-primary outline-none focus:border-brand focus:ring-2 focus:ring-brand/40"
                  onChange={(event) => setTitle(event.target.value)}
                  value={title}
                />
              </label>
              <div className="grid gap-2">
                <button
                  aria-expanded={timeOpen}
                  className="flex w-full items-center justify-between gap-3 rounded-md border border-border-default bg-primary px-3 py-3 text-left outline-none transition-colors hover:bg-hover focus-visible:ring-2 focus-visible:ring-brand/40"
                  onClick={() => setTimeOpen((current) => !current)}
                  type="button"
                >
                  <span>
                    <span className="block text-sm font-semibold text-text-secondary">
                      日付と時間
                    </span>
                    <span className="mt-1 block text-sm text-text-primary">{rangeLabel}</span>
                  </span>
                  <ChevronDown
                    aria-hidden
                    className={`h-4 w-4 shrink-0 text-text-muted transition-transform ${
                      timeOpen ? "rotate-180" : ""
                    }`}
                  />
                </button>
                {timeOpen ? (
                  <div className="grid gap-4 sm:grid-cols-3">
                    <label className="grid gap-2">
                      <span className="text-sm font-semibold text-text-secondary">日付</span>
                      <input
                        className="h-10 rounded-md border border-border-default bg-primary px-3 text-sm text-text-primary outline-none focus:border-brand focus:ring-2 focus:ring-brand/40"
                        onChange={(event) => setDate(normalizeEventDate(event.target.value))}
                        type="date"
                        value={date}
                      />
                    </label>
                    <label className="grid gap-2">
                      <span className="text-sm font-semibold text-text-secondary">開始時刻</span>
                      <input
                        className="h-10 rounded-md border border-border-default bg-primary px-3 text-sm text-text-primary outline-none focus:border-brand focus:ring-2 focus:ring-brand/40"
                        onChange={(event) => setStartTime(event.target.value)}
                        type="time"
                        value={startTime}
                      />
                    </label>
                    <label className="grid gap-2">
                      <span className="text-sm font-semibold text-text-secondary">所要時間</span>
                      <select
                        className="h-10 rounded-md border border-border-default bg-primary px-3 text-sm text-text-primary outline-none focus:border-brand focus:ring-2 focus:ring-brand/40"
                        onChange={(event) => setDuration(Number(event.target.value))}
                        value={duration}
                      >
                        {EVENT_DURATION_OPTIONS.map((minutes) => (
                          <option key={minutes} value={minutes}>
                            {minutes}分
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                ) : null}
              </div>
              <div className="grid gap-2">
                <span className="text-sm font-semibold text-text-secondary">カレンダー</span>
                <CalendarLabelSelector
                  allowCreate
                  lists={data?.lists ?? []}
                  onCreated={(list) =>
                    setData((current) =>
                      current ? { ...current, lists: [...current.lists, list] } : current,
                    )
                  }
                  onDeleted={(deletedId, replacement) =>
                    setData((current) => {
                      if (!current) return current
                      const remaining = current.lists.filter((item) => item.id !== deletedId)
                      return {
                        ...current,
                        lists: remaining.some((item) => item.id === replacement.id)
                          ? remaining
                          : [...remaining, replacement],
                      }
                    })
                  }
                  onSelect={setSelectedLabelId}
                  onUpdated={(updated) =>
                    setData((current) =>
                      current
                        ? {
                            ...current,
                            lists: current.lists.map((item) =>
                              item.id === updated.id ? updated : item,
                            ),
                          }
                        : current,
                    )
                  }
                  selectedId={selectedLabelId}
                />
              </div>
              <div className="flex h-10 items-center justify-between rounded-md border border-border-default bg-primary px-3">
                <span className="text-sm font-semibold text-text-secondary">繰り返し</span>
                <span className="text-sm text-text-muted">なし</span>
              </div>
              <label className="grid gap-2">
                <span className="text-sm font-semibold text-text-secondary">メモを追加</span>
                <textarea
                  className="min-h-24 rounded-md border border-border-default bg-primary p-3 text-sm text-text-primary outline-none focus:border-brand focus:ring-2 focus:ring-brand/40"
                  onChange={(event) => setDescription(event.target.value)}
                  value={description}
                />
              </label>
            </div>
          </section>
          <button
            className="h-12 w-full rounded-md bg-brand text-sm font-semibold text-brand-foreground hover:bg-brand-hover disabled:opacity-50"
            disabled={!canSave || saving}
            type="submit"
          >
            {saving ? "作成中…" : "予定を作成"}
          </button>
        </form>
      )}
    </main>
  )
}

function candidateDayLabel(value: string) {
  return new Intl.DateTimeFormat("ja-JP", {
    month: "long",
    day: "numeric",
    weekday: "short",
  }).format(new Date(`${value}T00:00:00`))
}

export function MeetCreationScreen({ initialDate }: { initialDate?: string }) {
  const router = useRouter()
  const date = useMemo(() => normalizeEventDate(initialDate), [initialDate])
  const { data, error, loading, selectedLabelId, setData, setError, setSelectedLabelId } =
    useCalendarCreation(date)
  const [candidateInput, setCandidateInput] = useState("")
  const [candidates, setCandidates] = useState<string[]>([date])
  const [participants, setParticipants] = useState<Person[]>([])
  const [startTime, setStartTime] = useState(DEFAULT_EVENT_START_TIME)
  const [duration, setDuration] = useState(DEFAULT_EVENT_DURATION_MINUTES)
  const [note, setNote] = useState("")
  const [saving, setSaving] = useState(false)
  const participantIds = participants.map((person) => person.id)
  const extraCandidates = candidates.filter((item) => item !== date)
  const suggestionPeople = useMemo(
    () => (data?.connections ?? []).map((connection) => connection.user),
    [data?.connections],
  )
  const canSave = canCreateMeet({
    labelId: selectedLabelId,
    candidates,
    startTime,
    participantIds,
  })
  const dayLabel = new Intl.DateTimeFormat("ja-JP", {
    year: "numeric",
    month: "long",
    day: "numeric",
    weekday: "short",
  }).format(new Date(`${date}T00:00:00`))

  function addCandidate() {
    setCandidates((current) => addMeetCandidate(current, candidateInput))
    setCandidateInput("")
  }

  async function save() {
    const firstDate = [...candidates].sort()[0]
    const start = eventStartAt(firstDate, startTime)
    if (!canSave || !selectedLabelId || !firstDate || saving) return
    setSaving(true)
    setError(null)
    try {
      const result = await createCalendarEvent({
        calendar_list_id: selectedLabelId,
        title: MEET_EVENT_TITLE,
        description: meetEventDescription(note, candidates, startTime, duration),
        start_at: start.toISOString(),
        end_at: eventEndAt(start, duration).toISOString(),
        participant_user_ids: participantIds,
        meet_candidates: meetCandidateStarts(candidates, startTime),
      })
      if (result.google_sync_error) {
        setError(`予定は作成しましたが Google カレンダーへの反映に失敗しました: ${result.google_sync_error}`)
        return
      }
      router.push(`/calendar?date=${date}`)
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : "Meet調整を作成できませんでした")
    } finally {
      setSaving(false)
    }
  }

  return (
    <main className="mx-auto w-full max-w-3xl px-5 py-6 md:px-8">
      <ScreenHeader
        date={date}
        description={dayLabel}
        icon={<Video aria-hidden className="h-5 w-5" />}
        title="Meet調整"
      />
      {error ? (
        <p className="mt-5 rounded-md border border-status-failed/30 bg-status-failed/10 p-3 text-sm text-status-failed">
          {error}
        </p>
      ) : null}
      {loading ? (
        <div className="mt-5 h-48 rounded-lg border border-border-default bg-card" />
      ) : (
        <form
          className="mt-5 grid gap-5"
          onSubmit={(event) => {
            event.preventDefault()
            void save()
          }}
        >
          <CalendarLabelSelector
            allowCreate
            lists={data?.lists ?? []}
            onCreated={(list) =>
              setData((current) =>
                current ? { ...current, lists: [...current.lists, list] } : current,
              )
            }
            onDeleted={(deletedId, replacement) =>
              setData((current) => {
                if (!current) return current
                const remaining = current.lists.filter((item) => item.id !== deletedId)
                return {
                  ...current,
                  lists: remaining.some((item) => item.id === replacement.id)
                    ? remaining
                    : [...remaining, replacement],
                }
              })
            }
            onSelect={setSelectedLabelId}
            onUpdated={(updated) =>
              setData((current) =>
                current
                  ? {
                      ...current,
                      lists: current.lists.map((item) =>
                        item.id === updated.id ? updated : item,
                      ),
                    }
                  : current,
              )
            }
            selectedId={selectedLabelId}
          />
          <section className="rounded-lg border border-border-default bg-card p-5">
            <h2 className="text-sm font-semibold text-text-primary">調整詳細</h2>
            <div className="mt-4 grid gap-4">
              <div className="grid gap-4 sm:grid-cols-3">
                <label className="grid gap-2">
                  <span className="text-sm font-semibold text-text-secondary">日付</span>
                  <input
                    className="h-10 rounded-md border border-border-default bg-primary px-3 text-sm text-text-primary"
                    disabled
                    type="date"
                    value={date}
                  />
                </label>
                <label className="grid gap-2">
                  <span className="text-sm font-semibold text-text-secondary">開始時刻</span>
                  <input
                    className="h-10 rounded-md border border-border-default bg-primary px-3 text-sm text-text-primary outline-none focus:border-brand focus:ring-2 focus:ring-brand/40"
                    onChange={(event) => setStartTime(event.target.value)}
                    type="time"
                    value={startTime}
                  />
                </label>
                <label className="grid gap-2">
                  <span className="text-sm font-semibold text-text-secondary">所要時間</span>
                  <select
                    className="h-10 rounded-md border border-border-default bg-primary px-3 text-sm text-text-primary outline-none focus:border-brand focus:ring-2 focus:ring-brand/40"
                    onChange={(event) => setDuration(Number(event.target.value))}
                    value={duration}
                  >
                    {EVENT_DURATION_OPTIONS.map((minutes) => (
                      <option key={minutes} value={minutes}>
                        {minutes}分
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="grid gap-2">
                <label
                  className="text-sm font-semibold text-text-secondary"
                  htmlFor="meet-extra-date"
                >
                  候補日を追加
                </label>
                <div className="flex gap-2">
                  <input
                    className="h-10 min-w-0 flex-1 rounded-md border border-border-default bg-primary px-3 text-sm text-text-primary outline-none focus:border-brand focus:ring-2 focus:ring-brand/40"
                    id="meet-extra-date"
                    onChange={(event) => setCandidateInput(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key !== "Enter") return
                      event.preventDefault()
                      addCandidate()
                    }}
                    type="date"
                    value={candidateInput}
                  />
                  <button
                    className="h-10 rounded-md border border-border-default px-4 text-sm font-semibold text-text-secondary hover:bg-hover"
                    onClick={addCandidate}
                    type="button"
                  >
                    追加
                  </button>
                </div>
                {extraCandidates.length > 0 ? (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {extraCandidates.map((item) => (
                      <button
                        aria-label={`${candidateDayLabel(item)}を候補から外す`}
                        className="inline-flex h-8 items-center gap-2 rounded-md bg-sidebar-active px-3 text-xs font-semibold text-text-secondary hover:bg-hover"
                        key={item}
                        onClick={() =>
                          setCandidates((current) => removeMeetCandidate(current, item, date))
                        }
                        type="button"
                      >
                        {candidateDayLabel(item)}
                        <X aria-hidden className="h-3.5 w-3.5" />
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
              <MeetParticipantPicker
                onChange={setParticipants}
                selectedIds={participantIds}
                selectedPeople={participants}
                suggestions={suggestionPeople}
              />
              <label className="grid gap-2">
                <span className="text-sm font-semibold text-text-secondary">メモ（任意）</span>
                <textarea
                  className="min-h-24 rounded-md border border-border-default bg-primary p-3 text-sm text-text-primary outline-none focus:border-brand focus:ring-2 focus:ring-brand/40"
                  onChange={(event) => setNote(event.target.value)}
                  value={note}
                />
              </label>
            </div>
          </section>
          <div className="flex justify-end gap-2">
            <Link
              className="inline-flex h-10 items-center rounded-md px-4 text-sm font-semibold text-text-secondary hover:bg-hover"
              href={`/calendar?date=${date}`}
            >
              キャンセル
            </Link>
            <button
              className="h-10 rounded-md bg-brand px-5 text-sm font-semibold text-brand-foreground hover:bg-brand-hover disabled:opacity-50"
              disabled={!canSave || saving}
              type="submit"
            >
              {saving ? "送信中…" : "送信する"}
            </button>
          </div>
        </form>
      )}
    </main>
  )
}
