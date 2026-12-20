"use client"

import { CalendarSharing } from "./CalendarSharing"
import { useState } from "react"
import { Check, ChevronLeft, ChevronRight, Pencil, Plus, Trash2, X } from "lucide-react"
import {
  createCalendarList,
  deleteCalendarList,
  updateCalendarList,
} from "@/lib/api/calendar"
import {
  CALENDAR_LABEL_COLORS,
  calendarLabelColorClasses,
  type CalendarLabelColor,
} from "@/lib/calendar-label-colors"
import type { CalendarList } from "@/types/calendar"
import { useConfirmDialog } from "@/components/common/ConfirmDialogProvider"

function toPaletteColor(color: string): CalendarLabelColor {
  if ((CALENDAR_LABEL_COLORS as string[]).includes(color)) {
    return color as CalendarLabelColor
  }
  if (color === "muted") return "slate"
  return "indigo"
}

export function CalendarLabelSelector({
  allowCreate = false,
  lists,
  onCreated,
  onDeleted,
  selectedId,
  onSelect,
  onUpdated,
}: {
  allowCreate?: boolean
  lists: CalendarList[]
  onCreated?: (list: CalendarList) => void
  onDeleted?: (deletedId: string, replacement: CalendarList) => void
  selectedId: string | null
  onSelect: (id: string) => void
  onUpdated?: (list: CalendarList) => void
}) {
  const confirmDelete = useConfirmDialog()
  const [sharingId, setSharingId] = useState<string | null>(null)
  const [isOpen, setIsOpen] = useState(false)
  const [isManaging, setIsManaging] = useState(false)
  const [mode, setMode] = useState<"create" | "edit" | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [name, setName] = useState("")
  const [color, setColor] = useState<CalendarLabelColor>("indigo")
  const [submitting, setSubmitting] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const selectedList = lists.find((list) => list.id === selectedId) ?? null
  const editingList = lists.find((list) => list.id === editingId) ?? null

  async function createLabel() {
    const trimmed = name.trim()
    if (!trimmed || submitting) return
    setSubmitting(true)
    setActionError(null)
    try {
      const list = await createCalendarList({ name: trimmed, color, visible: true })
      onCreated?.(lists.some(item => item.role) ? { ...list, role: "owner", shared: false } : list)
      onSelect(list.id)
      setName("")
      setColor("indigo")
      setMode(null)
    } catch (reason: unknown) {
      setActionError(reason instanceof Error ? reason.message : "予定ラベルを作成できませんでした")
    } finally {
      setSubmitting(false)
    }
  }

  async function updateLabel() {
    if (!editingList || !name.trim() || submitting) return
    setSubmitting(true)
    setActionError(null)
    try {
      const updated = await updateCalendarList(editingList.id, {
        name: name.trim(),
        color,
      })
      onUpdated?.({ ...editingList, ...updated })
      setMode(null)
    } catch (reason: unknown) {
      setActionError(reason instanceof Error ? reason.message : "予定ラベルを更新できませんでした")
    } finally {
      setSubmitting(false)
    }
  }

  async function deleteLabel() {
    if (!editingList || submitting) return
    const confirmed = await confirmDelete({
      title: `「${editingList.name}」を削除しますか？`,
      description: editingList.shared
        ? "共有を終了します。予定は削除されません。あなたの予定は別のラベルに、メンバーの予定はメンバー本人のラベルに移ります。"
        : "既存の予定は削除されず、別のラベルへ移動します。",
    })
    if (!confirmed) return
    setSubmitting(true)
    setActionError(null)
    try {
      const replacement = await deleteCalendarList(editingList.id)
      onDeleted?.(editingList.id, editingList.role ? { ...replacement, role: "owner", shared: false } : replacement)
      onSelect(replacement.id)
      setMode(null)
    } catch (reason: unknown) {
      setActionError(reason instanceof Error ? reason.message : "予定ラベルを削除できませんでした")
    } finally {
      setSubmitting(false)
    }
  }

  function openCreate() {
    setSharingId(null)
    setMode("create")
    setName("")
    setColor("indigo")
    setActionError(null)
  }

  function openEdit(list: CalendarList) {
    setSharingId(null)
    setMode("edit")
    setEditingId(list.id)
    setName(list.name)
    setColor(toPaletteColor(list.color))
    setActionError(null)
  }

  return (
    <>
      <button
        aria-label="予定ラベルを選択"
        className="flex w-full items-center justify-between rounded-lg border border-border-default bg-card px-4 py-4 text-left transition-colors hover:bg-hover/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
        onClick={() => setIsOpen(true)}
        type="button"
      >
        <span className="inline-flex min-w-0 items-center gap-3">
          {selectedList && (
            <span
              className={`h-2.5 w-2.5 shrink-0 rounded-full ${calendarLabelColorClasses(selectedList.color).dot}`}
            />
          )}
          <span className="truncate text-sm font-semibold text-text-primary">
            {selectedList?.name ?? "予定ラベルを追加"}
          </span>
        </span>
        {selectedList?.shared && <span className="ml-auto mr-2 shrink-0 text-xs text-brand">共有中</span>}
        <ChevronRight aria-hidden className="h-4 w-4 shrink-0 text-text-muted" />
      </button>

      {isOpen && (
        <div
          aria-modal="true"
          className="fixed inset-0 z-[60] overflow-y-auto bg-primary text-text-primary"
          role="dialog"
        >
          <header className="sticky top-0 z-10 border-b border-border-default bg-card/95 backdrop-blur-xl">
            <div className="mx-auto grid h-14 w-full max-w-2xl grid-cols-[80px_1fr_80px] items-center px-4">
              <button
                className="inline-flex h-10 items-center gap-1 justify-self-start rounded-md px-2 text-sm font-semibold text-text-secondary hover:bg-hover hover:text-text-primary"
                onClick={() => {
                  setSharingId(null)
                  setIsOpen(false)
                  setIsManaging(false)
                  setMode(null)
                }}
                type="button"
              >
                <ChevronLeft aria-hidden className="h-4 w-4" />
                戻る
              </button>
              <h2 className="text-center text-base font-semibold text-text-primary">予定ラベル</h2>
              <button
                className="h-10 justify-self-end rounded-md px-3 text-sm font-semibold text-brand hover:bg-brand-muted"
                onClick={() => {
                  setSharingId(null)
                  setIsManaging((current) => !current)
                  setMode(null)
                }}
                type="button"
              >
                {isManaging ? "完了" : "編集"}
              </button>
            </div>
          </header>

          <main className="mx-auto w-full max-w-2xl px-5 py-6 md:px-8">
            <div className="overflow-hidden rounded-lg border border-border-default bg-card">
              {lists.length === 0 ? (
                <p className="p-5 text-sm text-text-muted">予定ラベルがありません。</p>
              ) : (
                <div className="divide-y divide-border-default">
                  {lists.map((list) => {
                    const selected = list.id === selectedId
                    const colors = calendarLabelColorClasses(list.color)
                    return (
                      <div key={list.id}>
                        <div className="flex min-h-14 items-center gap-2 px-4">
                          <button
                            className="flex min-w-0 flex-1 items-center gap-3 py-4 text-left"
                            onClick={() => {
                              if (isManaging) return
                              onSelect(list.id)
                              setSharingId(null)
                              setIsOpen(false)
                            }}
                            type="button"
                          >
                            <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${colors.dot}`} />
                            <span className="truncate text-sm font-semibold text-text-primary">
                              {list.name}
                            </span>
                          </button>
                          {list.role && (
                            <button
                              aria-expanded={sharingId === list.id}
                              aria-label={`${list.name}の共有設定`}
                              className="min-h-11 shrink-0 rounded-md px-2 text-sm font-semibold text-brand hover:bg-brand-muted focus-visible:ring-2 focus-visible:ring-brand"
                              onClick={() => {
                                setMode(null)
                                setSharingId(sharingId === list.id ? null : list.id)
                              }}
                              type="button"
                            >
                              {list.shared ? "共有中" : "共有"}
                            </button>
                          )}
                          {isManaging && list.role !== "member" ? (
                            <button
                              aria-label={`${list.name}を編集`}
                              className="grid h-9 w-9 place-items-center rounded-md text-text-muted hover:bg-hover hover:text-text-primary"
                              onClick={() => openEdit(list)}
                              type="button"
                            >
                              <Pencil aria-hidden className="h-4 w-4" />
                            </button>
                          ) : selected ? (
                            <Check aria-label="選択中" className="h-4 w-4 text-brand" />
                          ) : null}
                        </div>
                        {sharingId === list.id && (
                          <CalendarSharing
                            list={list}
                            onChange={updated => onUpdated?.(updated)}
                            onLeft={replacement => {
                              onDeleted?.(list.id, replacement)
                              if (selectedId === list.id) onSelect(replacement.id)
                              setSharingId(null)
                            }}
                          />
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </div>

            {allowCreate && (
              <button
                className="mt-3 inline-flex h-12 w-full items-center justify-center gap-2 rounded-lg border border-dashed border-border-default text-sm font-semibold text-text-secondary transition-colors hover:border-brand/40 hover:bg-hover hover:text-text-primary"
                onClick={openCreate}
                type="button"
              >
                <Plus aria-hidden className="h-4 w-4" />
                予定ラベルを追加
              </button>
            )}

            {mode && (
              <section className="mt-6 rounded-lg border border-border-default bg-card p-5">
                <div className="flex items-center justify-between gap-3">
                  <h3 className="text-sm font-semibold text-text-primary">
                    {mode === "create" ? "予定ラベルを追加" : "予定ラベルを編集"}
                  </h3>
                  <button
                    aria-label="入力を閉じる"
                    className="grid h-8 w-8 place-items-center rounded-md text-text-muted hover:bg-hover hover:text-text-primary"
                    onClick={() => setMode(null)}
                    type="button"
                  >
                    <X aria-hidden className="h-4 w-4" />
                  </button>
                </div>
                <div className="mt-4 grid gap-4">
                  <label className="grid gap-2">
                    <span className="text-sm font-semibold text-text-secondary">
                      {mode === "create" ? "新しいラベル名" : "ラベル名"}
                    </span>
                    <input
                      autoFocus
                      className="h-10 rounded-md border border-border-default bg-primary px-3 text-sm text-text-primary outline-none focus:border-brand focus:ring-2 focus:ring-brand/40"
                      onChange={(event) => setName(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault()
                          void (mode === "create" ? createLabel() : updateLabel())
                        }
                      }}
                      placeholder="例: 会議"
                      value={name}
                    />
                  </label>
                  <div className="grid gap-2">
                    <span className="text-sm font-semibold text-text-secondary">色</span>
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
                  {actionError && <p className="text-sm text-status-failed">{actionError}</p>}
                  <div className="flex justify-between gap-2">
                    {mode === "edit" ? (
                      <button
                        className="inline-flex h-10 items-center gap-2 rounded-md px-3 text-sm font-semibold text-status-failed transition-colors hover:bg-status-failed/10 disabled:opacity-50"
                        disabled={submitting}
                        onClick={() => void deleteLabel()}
                        type="button"
                      >
                        <Trash2 aria-hidden className="h-4 w-4" />
                        削除
                      </button>
                    ) : (
                      <span />
                    )}
                    <button
                      className="inline-flex h-10 items-center gap-2 rounded-md bg-brand px-4 text-sm font-semibold text-white transition-colors hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-50"
                      disabled={!name.trim() || submitting}
                      onClick={() => void (mode === "create" ? createLabel() : updateLabel())}
                      type="button"
                    >
                      {submitting
                        ? mode === "create"
                          ? "作成中…"
                          : "保存中…"
                        : mode === "create"
                          ? "ラベルを作成"
                          : "変更を保存"}
                    </button>
                  </div>
                </div>
              </section>
            )}
          </main>
        </div>
      )}
    </>
  )
}
