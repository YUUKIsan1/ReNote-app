"use client"

import { useCalendarSession } from "@/lib/calendar/use-calendar-session"
import { LoadingRows } from "@/components/common/LoadingRows"
import { RetryLabel } from "@/components/common/ActionFeedback"
import { LabelMemos } from "./CalendarMemos"
import Link from "next/link"
import { CreateFab } from "@/components/dashboard/CreateFab"
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import {
  ArrowLeft,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Clock,
  Flag,
  FolderKanban,
} from "lucide-react"
import {
  chooseCalendarEventSlot,
  fetchCalendar,
  respondToCalendarEvent,
  updateCalendarEvent,
} from "@/lib/api/calendar"
import { GoogleConnectionContext } from "@/lib/google-calendar/connection-context"
import { shareInflight, type InflightBox } from "@/lib/google-calendar/share-inflight"
import type { GoogleCalendarConnection } from "@/types/google-calendar"
import { fetchGoogleCalendarConnection, fetchGoogleCalendarEvents } from "@/lib/api/google-calendar"
import { googleEventToCalendarItem } from "@/lib/google-calendar/to-calendar-event"
import {
  GOOGLE_CALENDAR_CHANGED_EVENT,
  loadConnectedGoogleCalendarEvents,
  mergeGoogleCalendarItems,
} from "@/lib/google-calendar/events"
import { googleCalendarRangeForViewport } from "@/lib/google-calendar/range"
import { useGoogleCalendarVisibility } from "@/lib/google-calendar/visibility"
import { japaneseHolidayItems, mergeHolidayItems } from "@/lib/holidays/japanese"
import {
  useJapaneseHolidaysVisibility,
} from "@/lib/holidays/visibility"
import { userFacingApiError } from "@/lib/api/client"
import { calendarLabelColorClasses } from "@/lib/calendar-label-colors"
import { MobileCalendarSection } from "@/components/calendar/MobileCalendarAgenda"
import { MonthCalendar } from "@/components/calendar/MonthCalendar"
import { DayTimeline, WeekTimeline } from "@/components/calendar/CalendarTimeline"
import { GoogleCalendarEventPanel } from "@/components/calendar/GoogleCalendarEventPanel"
import { SharedEventPanel } from "@/components/calendar/SharedEventPanel"
import {
  dateTimeInputValue,
  EditEventPanel,
  type EditingEventState,
} from "@/components/calendar/EventEditPanel"
import { WorkViewToggle } from "@/components/tasks/WorkViewToggle"
import {
  WEEKDAY_LABELS,
  addDays,
  addMonths,
  clampDayToMonth,
  dateFromKey,
  dayKey,
  monthDays,
  overlappingDayKeys,
  sameMonth,
  startOfDay,
  startOfMonth,
  weekRangeLabel,
} from "@/lib/calendar/dates"
import { eventClockLabelOnDay } from "@/lib/calendar/timeline"
import { projectCalendarPath } from "@/lib/projects/project-view"
import type { CalendarData, CalendarEventItem, CalendarList } from "@/types/calendar"

type CalendarView = "day" | "week" | "month" | "year"

const VIEW_OPTIONS: { value: CalendarView; label: string }[] = [
  { value: "day", label: "日表示" },
  { value: "week", label: "週表示" },
  { value: "month", label: "月表示" },
  { value: "year", label: "年表示" },
]
const MONTH_LABEL_FORMATTER = new Intl.DateTimeFormat("ja-JP", {
  year: "numeric",
  month: "long",
})
const DAY_LABEL_FORMATTER = new Intl.DateTimeFormat("ja-JP", {
  month: "long",
  day: "numeric",
  weekday: "short",
})
const YEAR_LABEL_FORMATTER = new Intl.DateTimeFormat("ja-JP", {
  year: "numeric",
})
const TIME_FORMATTER = new Intl.DateTimeFormat("ja-JP", {
  hour: "2-digit",
  minute: "2-digit",
})

function startOfWeek(date: Date) {
  const start = startOfDay(date)
  start.setDate(start.getDate() - start.getDay())
  return start
}

function startOfYear(date: Date) {
  return new Date(date.getFullYear(), 0, 1)
}

function addYears(date: Date, amount: number) {
  return new Date(date.getFullYear() + amount, date.getMonth(), 1)
}

function eventDayKey(event: CalendarEventItem) {
  return dayKey(new Date(event.start_at))
}

function sortCalendarEvents(events: CalendarEventItem[]) {
  return [...events].sort((a, b) => new Date(a.start_at).getTime() - new Date(b.start_at).getTime())
}

function formatTime(iso: string | null) {
  return iso ? TIME_FORMATTER.format(new Date(iso)) : "--:--"
}

function viewTitle(view: CalendarView, focusedDate: Date) {
  if (view === "day") return DAY_LABEL_FORMATTER.format(focusedDate)
  if (view === "week") {
    const start = startOfWeek(focusedDate)
    return weekRangeLabel(start, addDays(start, 6))
  }
  if (view === "year") return YEAR_LABEL_FORMATTER.format(focusedDate)
  return MONTH_LABEL_FORMATTER.format(focusedDate)
}

function AgendaEvent({
  event,
  day,
  onEdit,
}: {
  event: CalendarEventItem
  day: Date
  onEdit: (event: CalendarEventItem) => void
}) {
  const content = (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1.5 rounded-full border border-border-default px-2.5 py-1 text-xs font-semibold text-text-secondary">
          <Clock className="h-3.5 w-3.5" />
          {event.source === "holiday" ? "終日" : eventClockLabelOnDay(event.start_at, event.end_at, day)}
        </span>
        <span
          className={`rounded-full border px-2.5 py-1 text-xs font-semibold ${calendarLabelColorClasses(event.color).badge}`}
        >
          {event.source === "calendar" && !event.can_edit ? `共有 · ${event.calendar_list_name}` : event.calendar_list_name}
        </span>
      </div>
      <div>
        <p className="line-clamp-2 text-sm font-semibold text-text-primary group-hover:text-brand">
          {event.title}
        </p>
        {event.source === "holiday" ? (
          <p className="mt-2 inline-flex items-center gap-1.5 text-xs text-text-muted">
            <Flag aria-hidden className="h-3.5 w-3.5" />
            祝日
          </p>
        ) : event.source === "google_calendar" ? (
          <p className="mt-2 inline-flex items-center gap-1.5 text-xs text-text-muted">
            <CalendarDays aria-hidden className="h-3.5 w-3.5" />
            Google カレンダー
          </p>
        ) : (
          <p className="mt-2 inline-flex items-center gap-1.5 text-xs text-text-muted">
            <FolderKanban aria-hidden className="h-3.5 w-3.5" />
            @{event.owner.username ?? "user"}
          </p>
        )}
      </div>
    </>
  )

  if (event.task_id) {
    return (
      <Link
        className="group grid gap-2 rounded-md border border-border-default bg-card p-4 transition-colors hover:border-brand/40 hover:bg-hover/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
        href={`/tasks/${event.task_id}`}
      >
        {content}
      </Link>
    )
  }

  if (event.source === "calendar" || event.source === "google_calendar") {
    return (
      <button
        className="group grid gap-2 rounded-md border border-border-default bg-card p-4 text-left transition-colors hover:border-brand/40 hover:bg-hover/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
        onClick={() => onEdit(event)}
        type="button"
      >
        {content}
      </button>
    )
  }

  return (
    <div
      className="group grid gap-2 rounded-md border border-border-default bg-card p-4 transition-colors hover:border-brand/40 hover:bg-hover/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
    >
      {content}
    </div>
  )
}

function WeekView({
  focusedDate,
  selectedDay,
  eventsByDay,
  todayKey,
  onClickDay,
  onEditEvent,
}: {
  focusedDate: Date
  selectedDay: string
  eventsByDay: Map<string, CalendarEventItem[]>
  todayKey: string
  onClickDay: (date: Date) => void
  onEditEvent: (event: CalendarEventItem) => void
}) {
  const start = startOfWeek(focusedDate)
  const days = Array.from({ length: 7 }, (_, index) => addDays(start, index))

  return (
    <WeekTimeline
      days={days}
      eventsByDay={eventsByDay}
      onClickDay={onClickDay}
      onEditEvent={onEditEvent}
      selectedDay={selectedDay}
      todayKey={todayKey}
    />
  )
}

function YearView({
  focusedDate,
  todayKey,
  eventsByDay,
  onSelectMonth,
}: {
  focusedDate: Date
  todayKey: string
  eventsByDay: Map<string, CalendarEventItem[]>
  onSelectMonth: (date: Date) => void
}) {
  const yearStart = startOfYear(focusedDate)
  const months = Array.from({ length: 12 }, (_, index) => addMonths(yearStart, index))
  const today = dateFromKey(todayKey)

  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4">
      {months.map((month) => {
        const currentMonth = sameMonth(month, today)

        return (
          <button
            className={`min-w-0 rounded-xl border bg-card p-3 text-left transition-colors hover:border-brand/40 hover:bg-hover/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 sm:p-4 ${
              currentMonth ? "border-brand" : "border-border-default"
            }`}
            key={month.toISOString()}
            onClick={() => onSelectMonth(month)}
            type="button"
          >
            <h3 className="text-sm font-semibold text-text-primary">{month.getMonth() + 1}月</h3>
            <div className="mt-2 grid grid-cols-7 gap-0.5 overflow-hidden">
              {WEEKDAY_LABELS.map((label) => (
                <span
                  className="grid aspect-square min-h-4 place-items-center text-[10px] font-semibold text-text-muted"
                  key={`${month.getMonth()}-${label}`}
                >
                  {label}
                </span>
              ))}
              {monthDays(month).map((date) => {
                const key = dayKey(date)
                const count = eventsByDay.get(key)?.length ?? 0
                const todayCell = key === todayKey && sameMonth(date, month)

                return (
                  <span
                    className={`grid aspect-square min-h-5 place-items-center text-[10px] font-semibold ${
                      todayCell
                        ? "rounded-full bg-brand text-brand-foreground"
                        : !sameMonth(date, month)
                          ? "rounded text-text-muted/40"
                          : count > 0
                            ? "rounded bg-brand-muted text-brand"
                            : "rounded text-text-muted"
                    }`}
                    key={key}
                  >
                    {date.getDate()}
                  </span>
                )
              })}
            </div>
            <p className="mt-3 text-sm font-semibold text-brand">
              {month.getMonth() + 1}月の予定を見る
            </p>
          </button>
        )
      })}
    </div>
  )
}

function SidebarAgenda({
  loading,
  selectedDay,
  selectedEvents,
  upcomingEvents,
  onSelectEventDay,
  onEditEvent,
}: {
  loading: boolean
  selectedDay: string
  selectedEvents: CalendarEventItem[]
  upcomingEvents: CalendarEventItem[]
  onSelectEventDay: (event: CalendarEventItem) => void
  onEditEvent: (event: CalendarEventItem) => void
}) {
  return (
    <section>
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-text-muted">
            選択した日
          </p>
          <h2 className="mt-2 text-lg font-semibold text-text-primary">
            {DAY_LABEL_FORMATTER.format(dateFromKey(selectedDay))}
          </h2>
        </div>
        <span className="rounded-full bg-sidebar-active px-3 py-1 text-xs font-semibold text-text-secondary">
          {selectedEvents.length}
        </span>
      </div>

      <div className="mt-4 space-y-3">
        {loading ? (
          [0, 1, 2].map((item) => (
            <div className="h-28 rounded-lg border border-border-default bg-card motion-safe:animate-pulse" key={item} />
          ))
        ) : selectedEvents.length === 0 ? (
          <div className="rounded-lg border border-border-default bg-card p-5 text-sm leading-6 text-text-muted">
            この日の予定はありません。
          </div>
        ) : (
          selectedEvents.map((event) => (
            <AgendaEvent
              day={dateFromKey(selectedDay)}
              event={event}
              key={event.id}
              onEdit={onEditEvent}
            />
          ))
        )}
      </div>

      <div className="mt-5">
        <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-text-muted">
          今後の予定
        </p>
        <div className="mt-4 space-y-2">
          {loading ? (
            <div className="h-20 rounded-lg border border-border-default bg-card motion-safe:animate-pulse" />
          ) : upcomingEvents.length === 0 ? (
            <div className="rounded-lg border border-border-default bg-card p-4 text-sm text-text-muted">
              今後の予定はありません。
            </div>
          ) : (
            upcomingEvents.slice(0, 5).map((event) => (
              <button
                className="flex w-full items-center justify-between gap-3 rounded-md px-3 py-2 text-left transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
                key={event.id}
                onClick={() => onSelectEventDay(event)}
                type="button"
              >
                <span className="min-w-0">
                  <span className="block truncate text-sm font-semibold text-text-primary">
                    {event.title}
                  </span>
                  <span className="block text-xs text-text-muted">
                    {`${DAY_LABEL_FORMATTER.format(new Date(event.start_at))} ${formatTime(event.start_at)}`}
                  </span>
                </span>
                <ChevronRight className="h-4 w-4 shrink-0 text-text-muted" />
              </button>
            ))
          )}
        </div>
      </div>
    </section>
  )
}

function useMobileCalendarViewport() {
  const [matches, setMatches] = useState(false)
  useEffect(() => {
    const query = window.matchMedia("(max-width: 767px)")
    const update = () => setMatches(query.matches)
    update()
    query.addEventListener("change", update)
    return () => query.removeEventListener("change", update)
  }, [])
  return matches
}

// A different day can resolve to the same window. Keep the effect key stable across taps.
function useStableRange({ start_at, end_at }: { start_at: string; end_at: string }) {
  return useMemo(() => ({ start_at, end_at }), [start_at, end_at])
}

type CalendarProps = { initialDate?: string; projectId?: string; children?: ReactNode }

export function CalendarClient(props: CalendarProps) {
  const { owner, request, refresh } = useCalendarSession()
  if (owner === undefined) return <LoadingRows label="ログイン状態を確認中…" className="p-4" />
  if (!owner) return <div role="alert" className="space-y-3 p-4">
    <p>ログイン状態を確認できませんでした。</p>
    <button type="button" className="action-secondary" onClick={refresh}><RetryLabel /></button>
  </div>
  return <OwnedCalendar key={`${owner}:${props.projectId ?? ""}`} {...props} request={request} />
}

function OwnedCalendar({ initialDate, projectId, request, children }: CalendarProps & Pick<ReturnType<typeof useCalendarSession>, "request">) {
  const googleCalendarVisible = useGoogleCalendarVisibility()
  const holidaysVisible = useJapaneseHolidaysVisibility()
  const today = useMemo(() => new Date(), [])
  const initialFocusedDate = useMemo(() => {
    if (!initialDate || !/^\d{4}-\d{2}-\d{2}$/.test(initialDate)) return startOfDay(today)
    const parsed = dateFromKey(initialDate)
    return Number.isNaN(parsed.getTime()) ? startOfDay(today) : parsed
  }, [initialDate, today])
  const todayKey = dayKey(today)
  const [view, setView] = useState<CalendarView>("month")
  const [focusedDate, setFocusedDate] = useState(initialFocusedDate)
  const [selectedDay, setSelectedDay] = useState(() => dayKey(initialFocusedDate))
  const [calendarData, setCalendarData] = useState<CalendarData | null>(null)
  const [events, setEvents] = useState<CalendarEventItem[]>([])
  const [editingEvent, setEditingEvent] = useState<EditingEventState | null>(null)
  const [viewingGoogleEvent, setViewingGoogleEvent] = useState<CalendarEventItem | null>(null)
  const [viewingSharedEvent, setViewingSharedEvent] = useState<CalendarEventItem | null>(null)
  const [loading, setLoading] = useState(true)
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [createError, setCreateError] = useState<string | null>(null)
  const [selectedLabelId, setSelectedLabelId] = useState<string | null>(null)

  const yearView = view === "year"
  const start = yearView ? startOfYear(focusedDate) : addMonths(startOfMonth(focusedDate), -1)
  const calendarRange = useStableRange({
    start_at: start.toISOString(),
    end_at: (yearView ? addYears(start, 1) : addMonths(start, 3)).toISOString(),
  })
  // Mobile shows a week strip whose `view` stays "month", so widen the Google range to the
  // selected day's week (month ∪ week). PC keeps the existing range unchanged.
  const isMobileViewport = useMobileCalendarViewport()
  const googleCalendarRange = useStableRange(googleCalendarRangeForViewport(dayKey(focusedDate), view, isMobileViewport))
  const holidayItems = useMemo(
    () =>
      holidaysVisible && !projectId
        ? japaneseHolidayItems(calendarRange.start_at, calendarRange.end_at)
        : [],
    [calendarRange, holidaysVisible, projectId],
  )

  function defaultCalendarListId() {
    const lists = calendarData?.lists ?? []
    if (selectedLabelId && lists.some((list) => list.id === selectedLabelId)) {
      return selectedLabelId
    }

    const list = lists[0]
    if (!list) throw new Error("カレンダーリストが見つかりません")

    return list.id
  }

  function ensureSelectedLabel(lists: CalendarList[]) {
    setSelectedLabelId((current) => {
      if (current && lists.some((list) => list.id === current)) return current
      return lists[0]?.id ?? null
    })
  }

  function handleCreatedLabel(list: CalendarList) {
    setSelectedLabelId(list.id)
    setCalendarData((current) =>
      current
        ? {
            ...current,
            lists: current.lists.some((item) => item.id === list.id)
              ? current.lists
              : [...current.lists, list],
          }
        : current,
    )
  }

  const googleItemsRef = useRef<CalendarEventItem[]>([])

  // This instance is keyed by owner. A viewport/range change can cancel its
  // events without cancelling the connection read shared with the status row.
  const connection = useRef<InflightBox<GoogleCalendarConnection>>({ current: null })
  const loadConnection = useCallback(() => shareInflight(connection.current,
    () => fetchGoogleCalendarConnection(undefined, request)), [request])
  const googleCalendarLoadOptions = useCallback(
    (signal?: AbortSignal) =>
      projectId || !googleCalendarVisible
        ? { skip: true as const, signal }
        : {
            signal,
            fetchConnection: loadConnection,
            fetchEvents: (start: string, end: string, signal?: AbortSignal) => fetchGoogleCalendarEvents(start, end, signal, request),
          },
    [googleCalendarVisible, projectId, request, loadConnection],
  )

  function applyGoogleItems(items: CalendarEventItem[]) {
    googleItemsRef.current = items
    setEvents((current) => sortCalendarEvents(mergeGoogleCalendarItems(current, items)))
  }

  // A mutation may outlive the month it started in. Only the current effect
  // owns the range and its abort controller.
  const [revision, setRevision] = useState(0)
  const [syncError, setSyncError] = useState<string | null>(null)
  function reloadCalendar() {
    setLoading(true)
    setError(null)
    setSyncError(null)
    setRevision(value => value + 1)
  }

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    fetchCalendar({ ...calendarRange, ...(projectId ? { project_id: projectId } : {}) }, signal, request)
      .then((data) => {
        if (signal.aborted) return
        setCalendarData(data)
        setEvents(sortCalendarEvents(mergeGoogleCalendarItems(data.events, googleItemsRef.current)))
        ensureSelectedLabel(data.lists)
        setError(null)
      })
      .catch((fetchError: unknown) => {
        if (signal.aborted) return
        setError(userFacingApiError(fetchError, "カレンダーを読み込めませんでした"))
      })
      .finally(() => {
        if (!signal.aborted) setLoading(false)
      })

    return () => controller.abort()
  }, [calendarRange, projectId, revision, request])

  useEffect(() => {
    let active = true
    const controller = new AbortController()

    function applyLoadedGoogleEvents(googleEvents: Awaited<ReturnType<typeof loadConnectedGoogleCalendarEvents>>) {
      applyGoogleItems(googleEvents.map(googleEventToCalendarItem))
    }

    void loadConnectedGoogleCalendarEvents(
      googleCalendarRange,
      googleCalendarLoadOptions(controller.signal),
    ).then((googleEvents) => {
      if (active) applyLoadedGoogleEvents(googleEvents)
    })

    function reloadGoogle() {
      void loadConnectedGoogleCalendarEvents(
        googleCalendarRange,
        googleCalendarLoadOptions(controller.signal),
      ).then((googleEvents) => {
        if (active) applyLoadedGoogleEvents(googleEvents)
      })
    }

    window.addEventListener(GOOGLE_CALENDAR_CHANGED_EVENT, reloadGoogle)

    return () => {
      active = false
      controller.abort()
      window.removeEventListener(GOOGLE_CALENDAR_CHANGED_EVENT, reloadGoogle)
    }
  }, [googleCalendarLoadOptions, googleCalendarRange, revision])

  const displayedEvents = useMemo(
    () => sortCalendarEvents(mergeHolidayItems(events, holidayItems)),
    [events, holidayItems],
  )

  const eventsByDay = useMemo(() => {
    const grouped = new Map<string, CalendarEventItem[]>()

    displayedEvents.forEach((event) => {
      overlappingDayKeys(event.start_at, event.end_at).forEach((key) => {
        const bucket = grouped.get(key)
        if (bucket) {
          bucket.push(event)
          return
        }
        grouped.set(key, [event])
      })
    })

    return grouped
  }, [displayedEvents])

  const selectedEvents = eventsByDay.get(selectedDay) ?? []
  const focusedEvents = eventsByDay.get(dayKey(focusedDate)) ?? []
  const upcomingEvents = displayedEvents.filter((event) => {
    const key = eventDayKey(event)
    return key && key >= todayKey
  })
  const showAside = (calendarData?.connections.length ?? 0) > 0

  function move(amount: number) {
    if (view === "month" || view === "year") {
      const cursor =
        view === "month"
          ? addMonths(focusedDate, amount)
          : new Date(focusedDate.getFullYear() + amount, focusedDate.getMonth(), 1)
      const next = clampDayToMonth(dateFromKey(selectedDay), cursor)
      setFocusedDate(next)
      setSelectedDay(dayKey(next))
      return
    }

    const next = view === "day" ? addDays(focusedDate, amount) : addDays(focusedDate, amount * 7)
    setFocusedDate(next)
    setSelectedDay(dayKey(next))
  }

  function selectDate(date: Date) {
    setFocusedDate(startOfDay(date))
    setSelectedDay(dayKey(date))
  }

  function selectEventDay(event: CalendarEventItem) {
    selectDate(new Date(event.start_at))
  }

  function handleDayClick(date: Date) {
    selectDate(date)
    setCreateError(null)
  }

  function openEditEvent(event: CalendarEventItem) {
    if (event.source === "google_calendar") {
      setViewingGoogleEvent(event)
      return
    }
    if (event.source !== "calendar") return

    if (!event.can_edit) {
      setCreateError(null)
      setViewingSharedEvent(event)
      return
    }

    setCreateError(null)
    setEditingEvent({
      event,
      title: event.title,
      description: event.description,
      startAt: dateTimeInputValue(event.start_at),
      endAt: dateTimeInputValue(event.end_at),
      calendarListId: event.calendar_list_id ?? defaultCalendarListId(),
      participants: event.participants,
    })
  }

  async function saveEditingEvent() {
    if (!editingEvent) return
    const startAt = new Date(editingEvent.startAt)
    const endAt = new Date(editingEvent.endAt)

    if (!editingEvent.title.trim()) {
      setCreateError("タイトルを入力してください")
      return
    }

    if (Number.isNaN(startAt.getTime()) || Number.isNaN(endAt.getTime()) || endAt <= startAt) {
      setCreateError("終了時刻は開始時刻より後にしてください")
      return
    }

    setCreating(true)
    setCreateError(null)

    try {
      const result = await updateCalendarEvent(editingEvent.event.id, {
        calendar_list_id: editingEvent.calendarListId || defaultCalendarListId(),
        title: editingEvent.title.trim(),
        description: editingEvent.description,
        start_at: startAt.toISOString(),
        end_at: endAt.toISOString(),
        participant_user_ids: editingEvent.participants.map((person) => person.id),
      }, request)
      setEditingEvent(null)
      reloadCalendar()
      if (result.google_sync_error) {
        setSyncError(`予定は保存しましたが Google カレンダーへの反映に失敗しました: ${result.google_sync_error}`)
      }
    } catch (submitError: unknown) {
      setCreateError(submitError instanceof Error ? submitError.message : "予定を更新できませんでした")
    } finally {
      setCreating(false)
    }
  }

  async function respondToSharedEvent(response: "accepted" | "declined") {
    if (!viewingSharedEvent) return
    setCreating(true)
    setCreateError(null)

    try {
      await respondToCalendarEvent(viewingSharedEvent.id, response, request)
      setViewingSharedEvent(null)
      reloadCalendar()
    } catch (submitError: unknown) {
      setCreateError(submitError instanceof Error ? submitError.message : "回答を更新できませんでした")
    } finally {
      setCreating(false)
    }
  }

  async function chooseSlot(eventId: string, startAt: string) {
    setCreating(true)
    setCreateError(null)

    try {
      const result = await chooseCalendarEventSlot(eventId, startAt, request)
      setViewingSharedEvent(null)
      setEditingEvent(null)
      reloadCalendar()
      if (result.google_sync_error) {
        setSyncError(`予定は確定しましたが Google カレンダーへの反映に失敗しました: ${result.google_sync_error}`)
      }
    } catch (submitError: unknown) {
      setCreateError(submitError instanceof Error ? submitError.message : "候補を確定できませんでした")
    } finally {
      setCreating(false)
    }
  }

  return (
    <>
    <main className="mx-auto flex w-full max-w-[1360px] flex-col px-5 py-6 md:px-8">
      <div className="flex flex-col gap-3 border-b border-border-default pb-4">
        {projectId && (
          <Link
            className="inline-flex w-fit items-center gap-2 text-sm font-medium text-text-secondary transition-colors hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
            href={`/projects/${projectId}`}
          >
            <ArrowLeft aria-hidden className="h-4 w-4" />
            プロジェクトへ戻る
          </Link>
        )}
        <div className="flex items-center justify-between gap-3">
          <h1 className="text-xl font-semibold text-text-primary">{projectId ? "プロジェクトカレンダー" : "カレンダー"}</h1>
          <button
            className="action-secondary action-compact"
            onClick={() => {
              setFocusedDate(startOfDay(today))
              setSelectedDay(todayKey)
            }}
            type="button"
          >
            今日
          </button>
        </div>
        {projectId && (
          <WorkViewToggle
            boardHref={`/projects/${projectId}?view=board`}
            calendarHref={projectCalendarPath(projectId)}
            listHref={`/projects/${projectId}`}
            storyHref={`/projects/${projectId}?view=story`}
            view="calendar"
          />
        )}
        <div className="hidden items-center justify-between gap-3 md:flex">
          <div className="flex min-w-0 items-center gap-1">
            <button
              aria-label="前へ"
              className="action-icon shrink-0"
              onClick={() => move(-1)}
              type="button"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <h2 className="truncate text-lg font-semibold text-text-primary">
              {viewTitle(view, focusedDate)}
            </h2>
            <button
              aria-label="次へ"
              className="action-icon shrink-0"
              onClick={() => move(1)}
              type="button"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {!projectId && (
              <Link
                className="inline-flex h-9 items-center rounded-md px-2 text-sm font-semibold text-brand outline-none hover:text-brand-hover focus-visible:ring-2 focus-visible:ring-brand/40"
                href={`/journal?date=${selectedDay}`}
                prefetch={false}
              >
                {DAY_LABEL_FORMATTER.format(dateFromKey(selectedDay))}のジャーナルを開く
              </Link>
            )}
            <label className="sr-only" htmlFor="calendar-view">
              表示切替
            </label>
            <select
              className="h-11 shrink-0 rounded-md border border-border-default bg-card px-3 text-sm font-semibold text-text-primary outline-none md:h-9 transition-colors hover:bg-hover focus:border-brand focus:ring-2 focus:ring-brand/40"
              id="calendar-view"
              onChange={(event) => {
                const nextView = event.target.value as CalendarView
                setFocusedDate(dateFromKey(selectedDay))
                setView(nextView)
              }}
              value={view}
            >
              {VIEW_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {(error || syncError) && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-status-failed/30 bg-status-failed/10 p-4 text-sm text-status-failed">
          <span>{error || syncError}</span>
          <button
            className="action-secondary"
            onClick={reloadCalendar}
            type="button"
          >
            <RetryLabel />
          </button>
        </div>
      )}

      {!projectId && calendarData && !error && (
        <LabelMemos lists={calendarData.lists} />
      )}

      <div className="md:hidden">
        <MobileCalendarSection
          request={request}
          eventsByDay={eventsByDay}
          focusedDate={focusedDate}
          error={error}
          loading={loading}
          onOpenEvent={openEditEvent}
          onSelectDay={handleDayClick}
          selectedDay={selectedDay}
          showJournal={!projectId}
          todayKey={todayKey}
        />
      </div>

      <section
        className={`mt-5 hidden min-h-0 gap-5 md:grid ${
          showAside && view !== "month" ? "lg:grid-cols-[minmax(0,1fr)_340px]" : ""
        }`}
      >
        <div className="min-w-0">
          {loading ? (
            <div className="h-[620px] rounded-lg border border-border-default bg-card motion-safe:animate-pulse" />
          ) : view === "day" ? (
            <DayTimeline
              date={focusedDate}
              events={focusedEvents}
              isToday={dayKey(focusedDate) === todayKey}
              onEditEvent={openEditEvent}
            />
          ) : view === "week" ? (
            <WeekView
              focusedDate={focusedDate}
              onClickDay={handleDayClick}
              onEditEvent={openEditEvent}
              selectedDay={selectedDay}
              eventsByDay={eventsByDay}
              todayKey={todayKey}
            />
          ) : view === "year" ? (
            <YearView
              focusedDate={focusedDate}
              onSelectMonth={(month) => {
                const next = sameMonth(today, month) ? startOfDay(today) : month
                setFocusedDate(next)
                setSelectedDay(dayKey(next))
                setView("month")
              }}
              eventsByDay={eventsByDay}
              todayKey={todayKey}
            />
          ) : (
            <MonthCalendar
              eventsByDay={eventsByDay}
              focusedDate={focusedDate}
              onOpenEvent={openEditEvent}
              onSelectDay={handleDayClick}
              selectedDay={selectedDay}
              todayKey={todayKey}
            />
          )}
        </div>

        {showAside ? (
          <aside className="min-w-0 space-y-5">
            {calendarData && calendarData.connections.length > 0 && (
              <section className="rounded-lg border border-border-default bg-card p-4">
                <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-text-muted">
                  予定の比較
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  {calendarData.connections.map((connection) => (
                    <span
                      className="inline-flex items-center gap-2 rounded-full border border-border-default px-3 py-1 text-xs font-semibold text-text-secondary"
                      key={connection.id}
                    >
                      <span className="grid h-5 w-5 place-items-center rounded-full bg-sidebar-active text-[10px]">
                        {connection.user.initials}
                      </span>
                      @{connection.user.username ?? "user"}
                    </span>
                  ))}
                </div>
              </section>
            )}
            {view !== "month" && (
              <SidebarAgenda
                loading={loading}
                onEditEvent={openEditEvent}
                onSelectEventDay={selectEventDay}
                selectedDay={selectedDay}
                selectedEvents={selectedEvents}
                upcomingEvents={upcomingEvents}
              />
            )}
          </aside>
        ) : null}
      </section>

      {editingEvent && (
        <EditEventPanel
          creating={creating}
          editingEvent={editingEvent}
          error={createError}
          lists={calendarData?.lists ?? []}
          onChange={setEditingEvent}
          onChooseSlot={(startAt) => void chooseSlot(editingEvent.event.id, startAt)}
          onClose={() => setEditingEvent(null)}
          onCreatedLabel={handleCreatedLabel}
          onSubmit={saveEditingEvent}
          suggestions={(calendarData?.connections ?? []).map((connection) => connection.user)}
        />
      )}

      {viewingSharedEvent && (
        <SharedEventPanel
          creating={creating}
          error={createError}
          event={viewingSharedEvent}
          onChooseSlot={(startAt) => void chooseSlot(viewingSharedEvent.id, startAt)}
          onClose={() => setViewingSharedEvent(null)}
          onRespond={respondToSharedEvent}
        />
      )}

      {viewingGoogleEvent && (
        <GoogleCalendarEventPanel
          event={viewingGoogleEvent}
          onClose={() => setViewingGoogleEvent(null)}
        />
      )}

      {!editingEvent && !viewingGoogleEvent && !viewingSharedEvent && (
        <CreateFab allowCreateActions={false} calendarDay={projectId ? undefined : selectedDay} />
      )}
    </main>
    <GoogleConnectionContext.Provider value={loadConnection}>{children}</GoogleConnectionContext.Provider>
    </>
  )
}
