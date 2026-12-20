"use client"

import { useEffect, useId, useRef, useState, useTransition } from "react"
import {
  CalendarRange,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Lock,
  NotebookPen,
  Pencil,
  Trash2,
  X,
} from "lucide-react"
import {
  createJournalEntry,
  deleteJournalEntry,
  fetchJournalEntries,
  updateJournalEntry,
  type JournalEntry,
} from "@/lib/api/journal-entries"
import { ApiException, userFacingApiError } from "@/lib/api/client"
import { createSupabaseBrowserClient } from "@/lib/supabase/client"
import { useConfirmDialog } from "@/components/common/ConfirmDialogProvider"
import { GlassHighlight, SelectionLens } from "@/components/glass/Glass"
import { JournalWeeklyReview } from "@/components/journal/JournalWeeklyReview"
import { useJournalReminder } from "@/components/journal/JournalReminderProvider"

const DAY_KEY_FORMATTER = new Intl.DateTimeFormat("en-CA", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
})

const DAY_LABEL_FORMATTER = new Intl.DateTimeFormat("ja-JP", {
  month: "long",
  day: "numeric",
  weekday: "short",
})

function startOfDay(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate())
}

function addDays(date: Date, amount: number) {
  const next = new Date(date)
  next.setDate(next.getDate() + amount)
  return startOfDay(next)
}

function toDayKey(date: Date) {
  return DAY_KEY_FORMATTER.format(date)
}

function initialJournalDate(value?: string) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return startOfDay(new Date())
  const [year, month, day] = value.split("-").map(Number)
  const parsed = new Date(year, month - 1, day)
  return Number.isNaN(parsed.getTime()) ? startOfDay(new Date()) : startOfDay(parsed)
}

function formatTime(iso: string) {
  return new Intl.DateTimeFormat("ja-JP", {
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(iso))
}

function formatElapsedTime(totalSeconds: number) {
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60

  if (hours > 0) return `${hours}時間${String(minutes).padStart(2, "0")}分`
  if (minutes > 0) return `${minutes}分${String(seconds).padStart(2, "0")}秒`
  return `${seconds}秒`
}

const JOURNAL_VIEWS = [
  { id: "write", label: "書く", icon: NotebookPen },
  { id: "review", label: "週次レビュー", icon: CalendarRange },
] as const

export function JournalClient({ initialDate }: { initialDate?: string }) {
  const confirm = useConfirmDialog()
  const panelId = useId()
  const [today] = useState(() => startOfDay(new Date()))
  const [view, setView] = useState<"write" | "review">("write")
  const journalReminder = useJournalReminder()
  const [selectedDate, setSelectedDate] = useState(() => initialJournalDate(initialDate))
  const [entries, setEntries] = useState<JournalEntry[]>([])
  const [drafts, setDrafts] = useState<Record<string, { title: string; body: string }>>({})
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [editingEntry, setEditingEntry] = useState<JournalEntry | null>(null)
  const editingId = editingEntry?.id
  const [editingTitle, setEditingTitle] = useState("")
  const [editingBody, setEditingBody] = useState("")
  const [updatingId, setUpdatingId] = useState<string | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [elapsedSeconds, setElapsedSeconds] = useState(0)
  const [showElapsedTime, setShowElapsedTime] = useState(false)
  const [isPending, startTransition] = useTransition()
  const bodyRef = useRef<HTMLTextAreaElement>(null)

  const dayKey = toDayKey(selectedDate)
  const draft = drafts[dayKey]
  const { title = "", body = "" } = draft ?? {}
  const isToday = dayKey === toDayKey(today)
  const editChanged = editingEntry !== null &&
    (editingTitle !== editingEntry.title || editingBody !== editingEntry.body)
  const writeStatus = saving ? "記録を保存しています" : updatingId ? "記録を更新しています" : deletingId ? "記録を削除しています" : null
  const canSave = Boolean(body.trim()) && !saving

  useEffect(() => {
    const startedAt = Date.now()
    const updateElapsedTime = () => {
      setElapsedSeconds(Math.floor((Date.now() - startedAt) / 1000))
    }

    updateElapsedTime()
    const timer = window.setInterval(updateElapsedTime, 1000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    let cancelled = false

    async function load() {
      setLoading(true)
      setError(null)
      try {
        const supabase = createSupabaseBrowserClient()
        const {
          data: { session },
        } = await supabase.auth.getSession()
        if (!session) {
          if (!cancelled) {
            setError("ログイン状態を確認できませんでした。再読み込みしてください。")
            setEntries([])
          }
          return
        }

        const next = await fetchJournalEntries({ date: dayKey })
        if (!cancelled) setEntries(next)
      } catch (err) {
        if (!cancelled) {
          setError(userFacingApiError(err, "読み込みに失敗しました"))
          setEntries([])
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    }

    void load()
    return () => {
      cancelled = true
    }
  }, [dayKey])

  async function handleSave() {
    const trimmed = body.trim()
    if (!trimmed || saving) return

    setSaving(true)
    setError(null)
    try {
      const created = await createJournalEntry({
        entry_date: dayKey,
        mode: "inner",
        title: title.trim(),
        body: trimmed,
      })
      setEntries((prev) => [created, ...prev])
      setDrafts(current => {
        // Keep any input typed while the save was in flight.
        if (current[dayKey] !== draft) return current
        const next = { ...current }
        delete next[dayKey]
        return next
      })
      bodyRef.current?.focus()
    } catch (err) {
      setError(err instanceof ApiException ? err.error.message : "保存に失敗しました")
    } finally {
      setSaving(false)
    }
  }

  function beginEdit(entry: JournalEntry) {
    setError(null)
    setEditingEntry(entry)
    setEditingTitle(entry.title)
    setEditingBody(entry.body)
  }

  function cancelEdit() {
    setEditingEntry(null)
    setEditingTitle("")
    setEditingBody("")
  }

  async function handleUpdate(entry: JournalEntry) {
    const body = editingBody.trim()
    if (!body || updatingId) return

    setUpdatingId(entry.id)
    setError(null)
    try {
      const updated = await updateJournalEntry(entry.id, {
        title: editingTitle.trim(),
        body,
      })
      setEntries((prev) => prev.map((item) => (item.id === updated.id ? updated : item)))
      cancelEdit()
    } catch (err) {
      setError(err instanceof ApiException ? err.error.message : "更新に失敗しました")
    } finally {
      setUpdatingId(null)
    }
  }

  async function handleDelete(id: string) {
    if (deletingId) return
    const confirmed = await confirm({
      title: "この記録を削除しますか？",
      description: "削除した記録は元に戻せません。",
    })
    if (!confirmed) return

    setDeletingId(id)
    setError(null)
    try {
      await deleteJournalEntry(id)
      setEntries((prev) => prev.filter((entry) => entry.id !== id))
      if (editingId === id) cancelEdit()
    } catch (err) {
      setError(err instanceof ApiException ? err.error.message : "削除に失敗しました")
    } finally {
      setDeletingId(null)
    }
  }

  async function selectDay(date: Date) {
    if (writeStatus) return
    if (toDayKey(date) !== dayKey) {
      if (editChanged) {
        const discard = await confirm({
          title: "未保存の変更を破棄しますか？",
          description: "別の日を開くと、この記録の編集内容は保存されません。",
          confirmLabel: "破棄して移動",
        })
        if (!discard) return
      }
      cancelEdit()
      startTransition(() => setSelectedDate(date))
    }
    setView("write")
  }

  const writePanel = view === "write" ? (
    <>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-semibold tracking-normal text-text-primary">
              {isToday ? "今日" : DAY_LABEL_FORMATTER.format(selectedDate)}
            </h1>
            <span className="inline-flex items-center gap-1 text-xs text-text-muted">
              <Lock aria-hidden className="h-3 w-3" />
              非公開
            </span>
          </div>
          {!isToday && (
            <p className="mt-1 text-xs tabular-nums text-text-muted">{selectedDate.getFullYear()}</p>
          )}
        </div>

        <div className="ml-auto flex items-center gap-1">
          <button
            aria-pressed={showElapsedTime}
            aria-label={showElapsedTime ? "滞在時間を非表示" : "滞在時間を表示"}
            className={`mr-1 inline-flex h-11 items-center gap-1.5 md:h-8 rounded-md px-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 ${
              showElapsedTime
                ? "bg-sidebar-active text-text-primary"
                : "text-text-muted hover:bg-hover hover:text-text-primary"
            }`}
            onClick={() => setShowElapsedTime((visible) => !visible)}
            title={showElapsedTime ? "滞在時間を非表示" : "滞在時間を表示"}
            type="button"
          >
            <Clock3 aria-hidden className="h-3.5 w-3.5" />
            {showElapsedTime ? formatElapsedTime(elapsedSeconds) : "経過時間"}
          </button>
          <button
            aria-label="前の日"
            className="grid h-11 w-11 place-items-center md:h-8 md:w-8 rounded-md text-text-muted transition-colors hover:bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
            disabled={Boolean(writeStatus)}
            onClick={() => void selectDay(addDays(selectedDate, -1))}
            type="button"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          {!isToday && (
            <button
              className="h-11 rounded-md px-2 md:h-8 text-xs font-medium text-text-secondary transition-colors hover:bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
              disabled={Boolean(writeStatus)}
              onClick={() => void selectDay(today)}
              type="button"
            >
              今日へ
            </button>
          )}
          <button
            aria-label="次の日"
            className="grid h-11 w-11 place-items-center md:h-8 md:w-8 rounded-md text-text-muted transition-colors hover:bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
            disabled={Boolean(writeStatus)}
            onClick={() => void selectDay(addDays(selectedDate, 1))}
            type="button"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      </header>

      <section className="mt-8">
        <label className="block">
          <span className="sr-only">タイトル</span>
          <input
            className="w-full bg-transparent text-2xl font-semibold leading-tight text-text-primary outline-none placeholder:text-text-muted/70"
            onChange={(event) => setDrafts({ ...drafts, [dayKey]: { title: event.target.value, body } })}
            placeholder="ひとこと（任意）"
            value={title}
          />
        </label>
        <label className="mt-4 block">
          <span className="sr-only">本文</span>
          <textarea
            className="min-h-[220px] w-full resize-none bg-transparent text-base leading-8 text-text-primary outline-none placeholder:text-text-muted/70"
            onChange={(event) => setDrafts({ ...drafts, [dayKey]: { title, body: event.target.value } })}
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                event.preventDefault()
                void handleSave()
              }
            }}
            placeholder="今日の気づきや考えを、ここに残す"
            ref={bodyRef}
            value={body}
          />
        </label>
        <div className="mt-4 flex items-center justify-between gap-3 border-t border-border-default pt-4">
          <p className="text-xs text-text-muted">⌘/Ctrl + Enter</p>
          <button
            className="inline-flex h-11 items-center justify-center rounded-md bg-brand px-3.5 md:h-9 text-sm font-semibold text-brand-foreground transition-colors hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50"
            disabled={!canSave}
            onClick={() => void handleSave()}
            type="button"
          >
            {saving ? "記録中…" : "記録する"}
          </button>
        </div>
      </section>

      {error && (
        <p className="mt-4 text-sm text-status-failed">{error}</p>
      )}

      <section className="mt-12">
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="text-xs font-semibold uppercase tracking-[0.14em] text-text-muted">
            この日の記録
          </h2>
          <span className="text-xs tabular-nums text-text-muted">{entries.length}</span>
        </div>

        {loading || isPending ? (
          <p className="mt-6 text-sm text-text-muted">読み込み中…</p>
        ) : entries.length === 0 ? (
          <p className="mt-6 text-sm text-text-muted">まだ何もない。一行でいい。</p>
        ) : (
          <ul className="mt-2 divide-y divide-border-default">
            {entries.map((entry) => {
              const isEditing = editingId === entry.id
              const isUpdating = updatingId === entry.id
              const isDeleting = deletingId === entry.id

              return (
                <li className="group py-5" key={entry.id}>
                  {isEditing ? (
                    <div className="rounded-lg border border-border-default bg-card p-3">
                      <input
                        aria-label="記録のタイトル"
                        className="w-full bg-transparent text-sm font-semibold text-text-primary outline-none placeholder:text-text-muted"
                        onChange={(event) => setEditingTitle(event.target.value)}
                        placeholder="ひとこと（任意）"
                        value={editingTitle}
                      />
                      <textarea
                        aria-label="記録の本文"
                        className="mt-3 min-h-28 w-full resize-y bg-transparent text-[15px] leading-7 text-text-primary outline-none placeholder:text-text-muted"
                        onChange={(event) => setEditingBody(event.target.value)}
                        value={editingBody}
                      />
                      <div className="mt-3 flex justify-end gap-2 border-t border-border-default pt-3">
                        <button
                          className="inline-flex h-11 items-center gap-1.5 md:h-8 rounded-md px-2.5 text-xs font-semibold text-text-secondary hover:bg-hover hover:text-text-primary"
                          disabled={isUpdating}
                          onClick={cancelEdit}
                          type="button"
                        >
                          <X className="h-3.5 w-3.5" />
                          キャンセル
                        </button>
                        <button
                          className="inline-flex h-11 items-center gap-1.5 md:h-8 rounded-md bg-brand px-2.5 text-xs font-semibold text-brand-foreground hover:bg-brand-hover disabled:opacity-50"
                          disabled={!editingBody.trim() || isUpdating}
                          onClick={() => void handleUpdate(entry)}
                          type="button"
                        >
                          <Check className="h-3.5 w-3.5" />
                          {isUpdating ? "保存中…" : "保存"}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                          <time className="text-xs tabular-nums text-text-muted" dateTime={entry.created_at}>
                            {formatTime(entry.created_at)}
                          </time>
                          {entry.title ? (
                            <p className="text-sm font-semibold text-text-primary">{entry.title}</p>
                          ) : null}
                        </div>
                        <p className="mt-2 whitespace-pre-wrap text-[15px] leading-7 text-text-secondary">
                          {entry.body}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          aria-label="編集"
                          className="grid h-11 w-11 place-items-center md:h-8 md:w-8 rounded-md text-text-muted transition-colors hover:bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
                          onClick={() => beginEdit(entry)}
                          type="button"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          aria-label="削除"
                          className="grid h-11 w-11 place-items-center md:h-8 md:w-8 rounded-md text-text-muted transition-colors hover:bg-hover hover:text-status-failed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 disabled:opacity-50"
                          disabled={isDeleting}
                          onClick={() => void handleDelete(entry.id)}
                          type="button"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </section>
    </>
  ) : null

  return (
    <div className={`mx-auto w-full px-5 pb-16 pt-6 md:px-8 ${view === "review" ? "max-w-5xl" : "max-w-3xl"}`}>
      <div
        aria-label="ジャーナル表示"
        className="glass-track relative isolate mx-auto mb-5 grid w-full max-w-xs grid-cols-2 p-1"
        data-glass-host=""
        role="tablist"
        onKeyDown={event => {
          if (writeStatus || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return
          event.preventDefault()
          const tabs = event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')
          const next = event.key === "Home" ? 0 : event.key === "End" ? 1 : view === "write" ? 1 : 0
          tabs[next].focus()
          setView(JOURNAL_VIEWS[next].id)
        }}
      >
        <SelectionLens value={view} />
        {JOURNAL_VIEWS.map(({ id, label, icon: Icon }) => {
          const selected = id === view
          return (
            <button
              key={id}
              id={`${panelId}-${id}`}
              type="button"
              role="tab"
              aria-controls={panelId}
              aria-selected={selected}
              tabIndex={selected ? 0 : -1}
              disabled={!selected && Boolean(writeStatus)}
              className={`relative flex h-11 items-center justify-center gap-1.5 rounded-full text-sm font-semibold outline-none focus-visible:ring-2 focus-visible:ring-brand disabled:cursor-wait disabled:opacity-60 ${
                selected ? "text-brand-light" : "text-text-secondary hover:text-text-primary"
              }`}
              onClick={() => setView(id)}
            >
              {selected && <GlassHighlight />}
              <Icon aria-hidden className="relative h-4 w-4" />
              <span className="relative">{label}</span>
            </button>
          )
        })}
      </div>
      <p role="status" className="mb-3 text-center text-xs text-text-secondary empty:hidden">
        {writeStatus && `${writeStatus}。完了後に切り替えられます。`}
      </p>
      <div role="tabpanel" id={panelId} aria-labelledby={`${panelId}-${view}`}>
        {writePanel ?? (
          <JournalWeeklyReview
            dateSelectionDisabled={Boolean(writeStatus)}
            onReminderTimeChange={journalReminder.setTime}
            onSelectDate={date => void selectDay(date)}
            onToggleReminder={() => void journalReminder.toggle()}
            reminder={journalReminder.preference}
            reminderMessage={journalReminder.message}
            today={today}
          />
        )}
      </div>
    </div>
  )
}
