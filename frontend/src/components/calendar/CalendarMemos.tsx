"use client"

import { LoadingRows } from "@/components/common/LoadingRows"
import { ActionLabel, RetryLabel } from "@/components/common/ActionFeedback"
import { useEffect, useRef, useState } from "react"
import { ChevronDown, NotebookPen } from "lucide-react"
import { useConfirmDialog } from "@/components/common/ConfirmDialogProvider"
import { createCalendarMemo, fetchCalendarMemos, type CalendarMemo, type CalendarMemoTarget } from "@/lib/api/calendar"
import { deleteMemo, updateMemo } from "@/lib/api/memos"
import type { CalendarEventItem, CalendarList } from "@/types/calendar"

const stamp = new Intl.DateTimeFormat("ja-JP", { dateStyle: "short", timeStyle: "short" })

function unavailable(error: unknown) {
  return error instanceof Error && "status" in error && (error.status === 404 || error.status === 503)
}

export function CalendarMemos({ kind, id }: CalendarMemoTarget) {
  const confirm = useConfirmDialog()
  const [notes, setNotes] = useState<CalendarMemo[] | null>(null)
  const editor = useRef<HTMLTextAreaElement>(null)
  const [draft, setDraft] = useState("")
  const [editing, setEditing] = useState<string | null>(null)
  const [pendingAction, setPendingAction] = useState<string | null>(null)
  const pending = pendingAction !== null
  const [error, setError] = useState("")
  const [revision, setRevision] = useState(0)

  useEffect(() => {
    let active = true
    fetchCalendarMemos({ kind, id }).then(result => {
      if (active) setNotes(result.memos)
    }).catch(reason => {
      if (!active) return
      setNotes(null)
      setError(unavailable(reason) ? "このメモは表示できません" : "メモを読み込めませんでした")
    })
    return () => { active = false }
  }, [kind, id, revision])

  function reset() {
    setDraft("")
    setEditing(null)
    setError("")
  }

  async function save(removeId?: string) {
    if (pending || !notes) return
    if (removeId && !await confirm({ title: "このメモを削除しますか？", description: "削除すると元に戻せません。", confirmLabel: "削除する" })) return
    setPendingAction(removeId ?? "save")
    setError("")
    try {
      if (removeId) {
        await deleteMemo(removeId)
        setNotes(notes.filter(note => note.id !== removeId))
        if (editing === removeId) reset()
      } else if (editing) {
        const changed = await updateMemo(editing, { memo_text: draft.trim() })
        if (changed) setNotes(notes.map(note => note.id === editing ? { ...note, memo_text: changed.memo_text } : note))
        else {
          setNotes(null)
          setRevision(value => value + 1)
        }
        reset()
      } else {
        const { memo } = await createCalendarMemo({ kind, id }, draft.trim())
        setNotes([memo, ...notes])
        reset()
      }
    } catch (reason) {
      if (unavailable(reason)) {
        reset()
        setNotes(null)
        setError("このメモは表示できません")
      } else setError(removeId ? "メモを削除できませんでした" : "メモを保存できませんでした")
    } finally {
      setPendingAction(null)
    }
  }

  return (
    <div className="min-w-0 text-sm text-text-secondary">
      {error && <p role="alert" className="text-status-failed">{error}</p>}
      {!notes && (error
        ? <button type="button" className="action-secondary" onClick={() => { setError(""); setRevision(value => value + 1) }}><RetryLabel /></button>
        : <LoadingRows label="読み込み中…" rows={2} />)}
      {notes && <>
        <p className="mb-2 text-xs leading-5 text-text-muted">
          {kind === "lists" ? "この予定ラベルを共有する人が読めます。" : "予定の作成者、参加者、予定ラベルを共有する人が読めます。"}
        </p>
        <textarea
          ref={editor}
          aria-label={editing ? "メモを編集" : "メモを入力"}
          className="block w-full resize-y rounded-md border border-border-default bg-primary p-2 text-base text-text-primary focus:border-brand focus:outline-none"
          disabled={pending}
          onChange={e => setDraft(e.target.value)}
          placeholder="メモを入力"
          rows={2}
          value={draft}
        />
        <div className="mt-3 flex flex-wrap justify-end gap-2">
          {editing && <button type="button" className="action-secondary" disabled={pending} onClick={reset}>キャンセル</button>}
          <button aria-busy={pendingAction === "save"} type="button" className="action-primary" disabled={pending || !draft.trim()} onClick={() => void save()}>
            <ActionLabel busy={pendingAction === "save"} pendingText={editing ? "保存中…" : "追加中…"}>{editing ? "変更を保存" : "メモを追加"}</ActionLabel>
          </button>
        </div>
        {notes.length === 0 && <p className="text-xs text-text-muted">まだメモはありません</p>}
        <ul className="divide-y divide-border-default">
          {notes.map(note => (
            <li key={note.id} className="py-2 [overflow-wrap:anywhere]">
              <div className="flex flex-wrap items-center justify-between gap-1 text-xs text-text-muted">
                <span className="font-semibold text-text-secondary">@{note.author.username}</span>
                <time dateTime={note.created_at}>{stamp.format(new Date(note.created_at))}</time>
              </div>
              <p className="mt-1 whitespace-pre-wrap leading-6 text-text-primary">{note.memo_text}</p>
              {note.can_edit && <div className="mt-2 flex flex-wrap justify-end gap-2">
                <button type="button" className="action-secondary" disabled={pending || !!editing || !!draft} onClick={() => {
                  setEditing(note.id)
                  setDraft(note.memo_text)
                  editor.current?.focus()
                }}>編集</button>
                <button aria-busy={pendingAction === note.id} type="button" className="action-danger" disabled={pending} onClick={() => void save(note.id)}><ActionLabel busy={pendingAction === note.id} pendingText="削除中…">削除</ActionLabel></button>
              </div>}
            </li>
          ))}
        </ul>
      </>}
    </div>
  )
}

function MemoSection({ title, children }: { title: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <section className="mt-2 min-w-0 border-t border-border-default">
      <button type="button" aria-expanded={open} className="flex min-h-11 w-full items-center gap-2 rounded-md text-sm font-semibold text-text-secondary hover:bg-hover" onClick={() => setOpen(!open)}>
        <NotebookPen className="size-4 text-brand" />{title}
        <ChevronDown className={`ml-auto size-4 ${open ? "rotate-180" : ""}`} />
      </button>
      {open && <div className="pb-3">{children}</div>}
    </section>
  )
}

export function EventMemos({ event }: { event: CalendarEventItem }) {
  if (event.source !== "calendar" || event.busy_only || !event.memos_enabled) return null
  return <MemoSection title="予定のメモ" key={event.id}><CalendarMemos kind="events" id={event.id} /></MemoSection>
}

export function LabelMemos({ lists }: { lists: CalendarList[] }) {
  const [memoLabelId, setMemoLabelId] = useState<string | null>(null)
  const ready = lists.filter(list => list.memos_enabled)
  const id = ready.find(list => list.id === memoLabelId)?.id ?? ready[0]?.id
  if (!id) return null
  return (
    <MemoSection title="予定ラベルのメモ">
      <select aria-label="メモの予定ラベル" value={id} onChange={e => setMemoLabelId(e.target.value)}
        className="mb-3 h-11 w-full rounded-md border border-border-default bg-card px-2 text-base text-text-primary">
        {ready.map(list => <option key={list.id} value={list.id}>{list.name}{list.shared && "（共有中）"}</option>)}
      </select>
      <CalendarMemos key={id} kind="lists" id={id} />
    </MemoSection>
  )
}
