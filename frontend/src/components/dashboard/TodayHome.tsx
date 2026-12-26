"use client"

import { ActionLabel } from "@/components/common/ActionFeedback"
import { ActionGlass } from "@/components/glass/Glass"
import Link from "next/link"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { CalendarPlus, Check, ChevronDown, Clock } from "lucide-react"
import { chooseCalendarEventSlot, fetchCalendar, respondToCalendarEvent, updateCalendarEvent } from "@/lib/api/calendar"
import { fetchTasks, transitionTask } from "@/lib/api/tasks"
import { useDocumentListRevision } from "@/lib/documents/events"
import { useTaskListRevision } from "@/lib/tasks/use-task-list-revision"
import { fetchDocuments } from "@/lib/api/documents"
import { filterTodayShipments, type TodayShipmentRow } from "@/lib/home/today-shipments"
import {
  fetchGoogleCalendarConnectionShared,
  fetchGoogleCalendarEvents,
} from "@/lib/api/google-calendar"
import { googleEventToCalendarItem } from "@/lib/google-calendar/to-calendar-event"
import {
  loadConnectedGoogleCalendarEvents,
  mergeGoogleCalendarItems,
} from "@/lib/google-calendar/events"
import { googleCalendarDayRange } from "@/lib/google-calendar/range"
import { useGoogleCalendarVisibility } from "@/lib/google-calendar/visibility"
import { japaneseHolidayItems, mergeHolidayItems } from "@/lib/holidays/japanese"
import { useJapaneseHolidaysVisibility } from "@/lib/holidays/visibility"
import { userFacingApiError } from "@/lib/api/client"
import { DayTimeline } from "@/components/calendar/CalendarTimeline"
import { GoogleCalendarEventPanel } from "@/components/calendar/GoogleCalendarEventPanel"
import { SharedEventPanel } from "@/components/calendar/SharedEventPanel"
import {
  dateTimeInputValue,
  EditEventPanel,
  type EditingEventState,
} from "@/components/calendar/EventEditPanel"
import { dayKey, startOfDay } from "@/lib/calendar/dates"
import { readTodayCalendarCollapsed, writeTodayCalendarCollapsed } from "@/lib/home/today-calendar"
import type { CalendarData, CalendarEventItem, CalendarList } from "@/types/calendar"
import type { Task } from "@/types/task"
import type { DocumentItem } from "@/types/document"

const DAY_LABEL_FORMATTER = new Intl.DateTimeFormat("ja-JP", {
  month: "long",
  day: "numeric",
  weekday: "short",
})
const TIME_FORMATTER = new Intl.DateTimeFormat("ja-JP", {
  hour: "2-digit",
  minute: "2-digit",
})

function sortByTime<T extends { scheduled_at: string | null }>(items: T[]) {
  return [...items].sort(
    (a, b) => new Date(a.scheduled_at ?? 0).getTime() - new Date(b.scheduled_at ?? 0).getTime(),
  )
}

export function TodayHome() {
  const taskListRevision = useTaskListRevision()
  const documentListRevision = useDocumentListRevision()
  const today = useMemo(() => new Date(), [])
  const todayKey = dayKey(today)
  const googleCalendarVisible = useGoogleCalendarVisibility()
  const holidaysVisible = useJapaneseHolidaysVisibility()

  const [calendarData, setCalendarData] = useState<CalendarData | null>(null)
  const [events, setEvents] = useState<CalendarEventItem[]>([])
  const [tasks, setTasks] = useState<Task[]>([])
  const [shipments, setShipments] = useState<TodayShipmentRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [taskRefreshError, setTaskRefreshError] = useState<string | null>(null)
  const [completingId, setCompletingId] = useState<string | null>(null)
  const [editingEvent, setEditingEvent] = useState<EditingEventState | null>(null)
  const [viewingGoogleEvent, setViewingGoogleEvent] = useState<CalendarEventItem | null>(null)
  const [viewingSharedEvent, setViewingSharedEvent] = useState<CalendarEventItem | null>(null)
  const [calendarCollapsed, setCalendarCollapsed] = useState(false)
  const [saving, setSaving] = useState(false)
  const [editError, setEditError] = useState<string | null>(null)

  const googleItemsRef = useRef<CalendarEventItem[]>([])
  const taskReadGeneration = useRef(0)

  const todayRange = useMemo(() => {
    const start = startOfDay(today)
    const end = new Date(start)
    end.setDate(end.getDate() + 1)
    return { start_at: start.toISOString(), end_at: end.toISOString() }
  }, [today])

  const holidayItems = useMemo(
    () => (holidaysVisible ? japaneseHolidayItems(todayRange.start_at, todayRange.end_at) : []),
    [holidaysVisible, todayRange],
  )
  const displayedEvents = useMemo(
    () =>
      mergeHolidayItems(events, holidayItems).sort(
        (a, b) => new Date(a.start_at).getTime() - new Date(b.start_at).getTime(),
      ),
    [events, holidayItems],
  )

  const dayStartMs = new Date(todayRange.start_at).getTime()
  const overdueTasks = tasks.filter(
    (task) => task.scheduled_at !== null && new Date(task.scheduled_at).getTime() < dayStartMs,
  )
  const todayTasks = tasks.filter(
    (task) => task.scheduled_at === null || new Date(task.scheduled_at).getTime() >= dayStartMs,
  )

  function defaultCalendarListId() {
    const list = calendarData?.lists?.[0]
    if (!list) throw new Error("カレンダーリストが見つかりません")
    return list.id
  }

  function handleCreatedLabel(list: CalendarList) {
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
    setEditingEvent((current) =>
      current ? { ...current, calendarListId: list.id } : current,
    )
  }

  const fetchTodayData = useCallback(
    () =>
      Promise.all([
        fetchCalendar(todayRange),
        fetchTasks({
          preview: "home",
          preview_sources: ["scheduled_today", "overdue"],
          incomplete: true,
        }),
        fetchDocuments({ ship_on: "today", closed: "exclude", limit: 30 }).catch(() => [] as DocumentItem[]),
      ]),
    [todayRange],
  )

  const fetchGoogleItems = useCallback(async () => {
    const googleEvents = await loadConnectedGoogleCalendarEvents(
      googleCalendarDayRange(todayKey),
      googleCalendarVisible
        ? {
            fetchConnection: fetchGoogleCalendarConnectionShared,
            fetchEvents: fetchGoogleCalendarEvents,
          }
        : { skip: true },
    )
    return googleEvents.map(googleEventToCalendarItem)
  }, [googleCalendarVisible, todayKey])

  const applyToday = useCallback((data: CalendarData, taskItems: Task[] | undefined, documents: DocumentItem[] = []) => {
    setCalendarData(data)
    setEvents(mergeGoogleCalendarItems(data.events, googleItemsRef.current))
    if (taskItems) {
      setTasks(sortByTime(taskItems))
      setTaskRefreshError(null)
    }
    setShipments(filterTodayShipments(documents, today))
    setError(null)
  }, [today])

  function applyGoogleItems(items: CalendarEventItem[]) {
    googleItemsRef.current = items
    setEvents((current) => mergeGoogleCalendarItems(current, items))
  }

  async function reloadToday() {
    const currentTaskRead = ++taskReadGeneration.current
    try {
      const [data, taskItems, documents] = await fetchTodayData()
      applyToday(data, currentTaskRead === taskReadGeneration.current ? taskItems : undefined, documents)
    } catch (fetchError: unknown) {
      setError(userFacingApiError(fetchError, "今日の予定を読み込めませんでした"))
      return
    }
    applyGoogleItems(await fetchGoogleItems())
  }

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      setCalendarCollapsed(readTodayCalendarCollapsed(window.localStorage))
    })

    return () => window.cancelAnimationFrame(frame)
  }, [])

  function toggleCalendarCollapsed() {
    const next = !calendarCollapsed
    setCalendarCollapsed(next)
    writeTodayCalendarCollapsed(next, window.localStorage)
  }

  useEffect(() => {
    let active = true
    const currentTaskRead = ++taskReadGeneration.current

    fetchTodayData()
      .then(async ([data, taskItems, documents]) => {
        if (!active) return
        applyToday(data, currentTaskRead === taskReadGeneration.current ? taskItems : undefined, documents)
        const items = await fetchGoogleItems()
        if (active) applyGoogleItems(items)
      })
      .catch((fetchError: unknown) => {
        if (active) {
          setError(userFacingApiError(fetchError, "今日の予定を読み込めませんでした"))
        }
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => {
      active = false
    }
  }, [fetchTodayData, fetchGoogleItems, applyToday])

  useEffect(() => {
    if (taskListRevision === 0) return
    let active = true
    const currentTaskRead = ++taskReadGeneration.current
    fetchTasks({ preview: "home", preview_sources: ["scheduled_today", "overdue"], incomplete: true })
      .then((items) => {
        if (!active || currentTaskRead !== taskReadGeneration.current) return
        setTasks(sortByTime(items))
        setTaskRefreshError(null)
      })
      .catch((reason: unknown) => {
        if (active && currentTaskRead === taskReadGeneration.current) {
          setTaskRefreshError(userFacingApiError(reason, "作業を読み込めませんでした"))
        }
      })
    return () => { active = false }
  }, [taskListRevision])

  useEffect(() => {
    if (documentListRevision === 0) return
    let active = true
    fetchDocuments({ ship_on: "today", closed: "exclude", limit: 30 })
      .then((documents) => { if (active) setShipments(filterTodayShipments(documents, today)) })
      .catch(() => { /* Keep the last known list; the change itself was saved. */ })
    return () => { active = false }
  }, [documentListRevision, today])

  function openEditEvent(event: CalendarEventItem) {
    if (event.source === "google_calendar") {
      setViewingGoogleEvent(event)
      return
    }
    if (event.source !== "calendar") return
    if (!event.can_edit) {
      setEditError(null)
      setViewingSharedEvent(event)
      return
    }

    setEditError(null)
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
      setEditError("タイトルを入力してください")
      return
    }
    if (Number.isNaN(startAt.getTime()) || Number.isNaN(endAt.getTime()) || endAt <= startAt) {
      setEditError("終了時刻は開始時刻より後にしてください")
      return
    }

    setSaving(true)
    setEditError(null)
    try {
      const result = await updateCalendarEvent(editingEvent.event.id, {
        calendar_list_id: editingEvent.calendarListId || defaultCalendarListId(),
        title: editingEvent.title.trim(),
        description: editingEvent.description,
        start_at: startAt.toISOString(),
        end_at: endAt.toISOString(),
        participant_user_ids: editingEvent.participants.map((person) => person.id),
      })
      setEditingEvent(null)
      await reloadToday()
      if (result.google_sync_error) {
        setActionError(`予定は保存しましたが Google カレンダーへの反映に失敗しました: ${result.google_sync_error}`)
      }
    } catch (submitError: unknown) {
      setEditError(
        submitError instanceof Error ? submitError.message : "予定を更新できませんでした",
      )
    } finally {
      setSaving(false)
    }
  }

  async function respondToSharedEvent(response: "accepted" | "declined") {
    if (!viewingSharedEvent) return
    setSaving(true)
    setEditError(null)

    try {
      await respondToCalendarEvent(viewingSharedEvent.id, response)
      setViewingSharedEvent(null)
      await reloadToday()
    } catch (submitError: unknown) {
      setEditError(submitError instanceof Error ? submitError.message : "回答を更新できませんでした")
    } finally {
      setSaving(false)
    }
  }

  async function chooseSlot(eventId: string, startAt: string) {
    setSaving(true)
    setEditError(null)

    try {
      const result = await chooseCalendarEventSlot(eventId, startAt)
      setViewingSharedEvent(null)
      setEditingEvent(null)
      await reloadToday()
      if (result.google_sync_error) {
        setActionError(`予定は確定しましたが Google カレンダーへの反映に失敗しました: ${result.google_sync_error}`)
      }
    } catch (submitError: unknown) {
      setEditError(submitError instanceof Error ? submitError.message : "候補を確定できませんでした")
    } finally {
      setSaving(false)
    }
  }

  async function completeTask(taskId: string) {
    if (completingId) return
    setCompletingId(taskId)
    setActionError(null)
    try {
      await transitionTask(taskId, "approved", undefined, undefined, tasks.find(task => task.id === taskId))
      setTasks((current) => current.filter((task) => task.id !== taskId))
    } catch (completeError: unknown) {
      setActionError(
        completeError instanceof Error ? completeError.message : "完了にできませんでした",
      )
    } finally {
      setCompletingId(null)
    }
  }

  return (
    <section aria-labelledby="today-home-heading" className="mt-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-text-muted">
            {DAY_LABEL_FORMATTER.format(today)}
          </p>
          <h2 className="mt-1 text-xl font-semibold text-text-primary" id="today-home-heading">
            今日
          </h2>
        </div>
        <div className="flex items-center gap-2">
          <Link
            className="action-primary action-compact"
            href={`/calendar/events/new?date=${todayKey}`}
          >
            <CalendarPlus aria-hidden className="h-4 w-4" />
            予定を追加
          </Link>
          <Link
            className="action-secondary action-compact"
            href={`/calendar?date=${todayKey}`}
          >
            カレンダーで開く
          </Link>
          <button
            aria-controls="today-home-calendar"
            aria-expanded={!calendarCollapsed}
            className="grid h-11 w-11 shrink-0 place-items-center md:h-9 md:w-9 rounded-md text-text-muted transition-colors hover:bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
            onClick={toggleCalendarCollapsed}
            type="button"
          >
            <ChevronDown
              aria-hidden
              className={`h-4 w-4 transition-transform duration-150 ${calendarCollapsed ? "-rotate-90" : ""}`}
            />
            <span className="sr-only">
              {calendarCollapsed ? "今日のカレンダーを開く" : "今日のカレンダーを閉じる"}
            </span>
          </button>
        </div>
      </div>

      {error && (
        <div className="mt-4 rounded-md border border-status-failed/30 bg-status-failed/10 p-3 text-sm text-status-failed">
          {error}
        </div>
      )}

      <div className="mt-4" id="today-home-calendar">
        {calendarCollapsed ? (
          <button
            className="flex w-full items-center justify-between rounded-xl border border-border-default bg-card px-4 py-3 text-left text-sm text-text-secondary transition-colors hover:bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
            onClick={toggleCalendarCollapsed}
            type="button"
          >
            <span>{loading ? "予定を読み込み中…" : `今日の予定 ${displayedEvents.length}件`}</span>
            <span className="text-xs text-text-muted">開く</span>
          </button>
        ) : loading ? (
          <div className="h-64 rounded-xl border border-border-default bg-card" />
        ) : (
          <DayTimeline
            date={today}
            events={displayedEvents}
            isToday
            onEditEvent={openEditEvent}
          />
        )}
      </div>

      {!loading && shipments.length > 0 && (
        <div className="mt-6">
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-text-muted">
              今日出す
            </h3>
            <span className="rounded-full bg-sidebar-active px-3 py-1 text-xs font-semibold text-text-secondary">
              {shipments.length}
            </span>
          </div>
          <div className="mt-3 space-y-2">
            {shipments.map((item) => (
              <Link
                className="flex items-center gap-3 rounded-lg border border-border-default bg-card px-4 py-3 transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
                href={item.href}
                key={item.id}
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-text-primary">{item.title}</p>
                </div>
                <span className="shrink-0 rounded-full border border-border-default px-2 py-0.5 text-[11px] font-semibold text-text-muted">
                  {item.kindLabel}
                </span>
              </Link>
            ))}
          </div>
        </div>
      )}

      <div className="mt-6">
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-text-muted">
            やること
          </h3>
          {!loading && tasks.length > 0 && (
            <span className="rounded-full bg-sidebar-active px-3 py-1 text-xs font-semibold text-text-secondary">
              {tasks.length}
            </span>
          )}
        </div>

        {(actionError || taskRefreshError) && (
          <div className="mt-3 rounded-md border border-status-failed/30 bg-status-failed/10 p-3 text-sm text-status-failed">
            {actionError || taskRefreshError}
          </div>
        )}

        <div className="mt-3 space-y-4">
          {!loading && tasks.length === 0 && (
            <div className="rounded-lg border border-border-default bg-card p-4">
              <p className="text-sm text-text-muted">今日の作業はまだありません。</p>
              <Link
                data-glass-host=""
                className="action-primary glass-action mt-4"
                href="/tasks/new"
              >
                <ActionGlass />
                作業を追加
              </Link>
            </div>
          )}
          {overdueTasks.length > 0 && (
            <section>
              <p className="text-xs font-semibold text-status-failed">期限切れ</p>
              <div className="mt-2 space-y-2">
                {overdueTasks.map((task) => (
                  <TaskRow
                    completing={completingId === task.id}
                    key={task.id}
                    overdue
                    onComplete={() => void completeTask(task.id)}
                    task={task}
                  />
                ))}
              </div>
            </section>
          )}
          {todayTasks.length > 0 && (
            <section>
              {overdueTasks.length > 0 && (
                <p className="text-xs font-semibold text-text-muted">今日の作業</p>
              )}
              <div className={overdueTasks.length > 0 ? "mt-2 space-y-2" : "space-y-2"}>
                {todayTasks.map((task) => (
                  <TaskRow
                    completing={completingId === task.id}
                    key={task.id}
                    onComplete={() => void completeTask(task.id)}
                    task={task}
                  />
                ))}
              </div>
            </section>
          )}
        </div>
      </div>

      {editingEvent && (
        <EditEventPanel
          creating={saving}
          editingEvent={editingEvent}
          error={editError}
          lists={calendarData?.lists ?? []}
          onChange={setEditingEvent}
          onChooseSlot={(startAt) => void chooseSlot(editingEvent.event.id, startAt)}
          onClose={() => setEditingEvent(null)}
          onCreatedLabel={handleCreatedLabel}
          onSubmit={() => void saveEditingEvent()}
          suggestions={(calendarData?.connections ?? []).map((connection) => connection.user)}
        />
      )}
      {viewingSharedEvent && (
        <SharedEventPanel
          creating={saving}
          error={editError}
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
    </section>
  )
}

function TaskRow({
  task,
  overdue = false,
  completing,
  onComplete,
}: {
  task: Task
  overdue?: boolean
  completing: boolean
  onComplete: () => void
}) {
  return (
    <div className="flex items-center gap-3 rounded-lg border border-border-default bg-card px-4 py-3">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <Link
            className="truncate text-sm font-semibold text-text-primary transition-colors hover:text-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
            href={`/tasks/${task.id}`}
          >
            {task.title}
          </Link>
          {overdue && (
            <span className="shrink-0 rounded-full border border-status-failed/40 bg-status-failed/10 px-2 py-0.5 text-[11px] font-semibold text-status-failed">
              期限切れ
            </span>
          )}
        </div>
        <p className="mt-1 flex items-center gap-1 text-xs text-text-muted">
          <Clock aria-hidden className="h-3 w-3" />
          {task.scheduled_at
            ? `${TIME_FORMATTER.format(new Date(task.scheduled_at))} · ${task.time_budget_minutes}分`
            : `${task.time_budget_minutes}分`}
          {task.project_name && <span className="truncate"> · {task.project_name}</span>}
        </p>
      </div>
      <button
        aria-busy={completing}
        aria-label={`${task.title} を完了する`}
        className="action-primary shrink-0 action-compact"
        disabled={completing}
        onClick={onComplete}
        type="button"
      >
        <ActionLabel busy={completing} pendingText="完了中…" icon={<Check aria-hidden className="h-3.5 w-3.5" />}>完了する</ActionLabel>
      </button>
    </div>
  )
}
