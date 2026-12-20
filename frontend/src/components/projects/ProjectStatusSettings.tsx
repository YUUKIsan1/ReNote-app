"use client"

import { useState } from "react"
import { GripVertical, Loader2, Plus, Settings2, Trash2, X } from "lucide-react"
import {
  createProjectStatusOption,
  deleteProjectStatusOption,
  reorderProjectStatusOptions,
  updateProjectStatusOption,
} from "@/lib/api/projects"
import type { ProjectStatusCategory, ProjectStatusColor, ProjectStatusOption } from "@/types/task"
import { useConfirmDialog } from "@/components/common/ConfirmDialogProvider"
import { useProjectStatusOptions } from "@/components/projects/ProjectStatusOptionsContext"

const CATEGORIES: { value: ProjectStatusCategory; label: string }[] = [
  { value: "todo", label: "未着手" },
  { value: "in_progress", label: "進行中" },
  { value: "complete", label: "完了" },
]
const COLORS: ProjectStatusColor[] = ["gray", "blue", "purple", "green", "red", "yellow"]

export function ProjectStatusSettings({ projectId }: { projectId: string }) {
  const confirmDelete = useConfirmDialog()
  const statusOptions = useProjectStatusOptions()
  const [open, setOpen] = useState(false)
  const [draftName, setDraftName] = useState("")
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [draggedId, setDraggedId] = useState<string | null>(null)

  async function addOption() {
    const name = draftName.trim()
    if (!name || saving) return
    setSaving(true)
    setError(null)
    try {
      const option = await createProjectStatusOption(projectId, { name, category: "in_progress", color: "blue" })
      statusOptions.setOptions((current) => [...current, option])
      setDraftName("")
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "ステータスを追加できませんでした")
    } finally {
      setSaving(false)
    }
  }

  async function updateOption(option: ProjectStatusOption, input: Partial<ProjectStatusOption>) {
    try {
      const updated = await updateProjectStatusOption(projectId, option.id, input)
      statusOptions.setOptions((current) => current.map((item) => item.id === option.id ? updated : item))
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "ステータスを更新できませんでした")
    }
  }

  async function removeOption(option: ProjectStatusOption) {
    const confirmed = await confirmDelete({
      title: `「${option.name}」を削除しますか？`,
      description: "このステータスはプロジェクトで選択できなくなります。使用中のタスクは現在の状態を保ったまま、標準の表示に戻ります。",
    })
    if (!confirmed) return
    try {
      await deleteProjectStatusOption(projectId, option.id)
      statusOptions.setOptions((current) => current.filter((item) => item.id !== option.id))
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : "ステータスを削除できませんでした")
    }
  }

  async function moveOption(targetId: string) {
    if (!draggedId || draggedId === targetId) return
    const next = [...statusOptions.options]
    const from = next.findIndex((item) => item.id === draggedId)
    const to = next.findIndex((item) => item.id === targetId)
    if (from < 0 || to < 0) return
    const [moved] = next.splice(from, 1)
    next.splice(to, 0, moved)
    setDraggedId(null)
    try {
      const ordered = await reorderProjectStatusOptions(projectId, next.map((item) => item.id))
      statusOptions.setOptions(ordered)
    } catch (reorderError) {
      setError(reorderError instanceof Error ? reorderError.message : "並び順を更新できませんでした")
    }
  }

  return (
    <>
      <button className="inline-flex h-11 items-center gap-2 rounded-md border border-border-default px-3 text-sm font-medium text-text-secondary md:h-9 transition-colors hover:bg-hover hover:text-text-primary" onClick={() => setOpen(true)} type="button">
        <Settings2 aria-hidden className="h-4 w-4" />
        ステータス設定
      </button>
      {open && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-primary/70 p-3 backdrop-blur-sm sm:items-center" onClick={() => setOpen(false)}>
          <section aria-labelledby="project-status-settings-title" aria-modal="true" className="flex max-h-[calc(100dvh-1.5rem)] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-border-default bg-card p-5 shadow-2xl" onClick={(event) => event.stopPropagation()} role="dialog">
            <header className="flex items-start justify-between gap-4">
              <div>
                <h2 className="text-lg font-semibold text-text-primary" id="project-status-settings-title">ステータス</h2>
                <p className="mt-1 text-xs leading-5 text-text-muted">名前・カテゴリ・色を変更できます。ドラッグで並び順を変更します。</p>
              </div>
              <button aria-label="閉じる" className="grid h-11 w-11 shrink-0 place-items-center rounded-md text-text-muted hover:bg-hover hover:text-text-primary md:h-9 md:w-9" onClick={() => setOpen(false)} type="button"><X aria-hidden className="h-4 w-4" /></button>
            </header>
            <div className="mt-5 min-h-0 flex-1 space-y-2 overflow-y-auto">
              {statusOptions.options.map((option) => (
                <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border-default bg-primary p-2 md:flex-nowrap" draggable onDragStart={() => setDraggedId(option.id)} onDragOver={(event) => event.preventDefault()} onDrop={() => void moveOption(option.id)} key={option.id}>
                  <GripVertical aria-hidden className="h-4 w-4 shrink-0 cursor-grab text-text-muted" />
                  <input aria-label={`${option.name}の名前`} className="order-first h-11 min-w-0 basis-full flex-1 rounded-md border border-border-default bg-card px-2 py-1.5 text-sm text-text-primary outline-none focus:border-brand/60 md:order-none md:basis-auto md:h-9" defaultValue={option.name} onBlur={(event) => { const name = event.target.value.trim(); if (name && name !== option.name) void updateOption(option, { name }) }} />
                  <select aria-label={`${option.name}のカテゴリ`} className="h-11 w-28 rounded-md border border-border-default bg-card px-2 py-1.5 text-xs text-text-secondary md:h-9" onChange={(event) => void updateOption(option, { category: event.target.value as ProjectStatusCategory })} value={option.category}>
                    {CATEGORIES.map((category) => <option key={category.value} value={category.value}>{category.label}</option>)}
                  </select>
                  <select aria-label={`${option.name}の色`} className="h-11 w-20 rounded-md border border-border-default bg-card px-2 py-1.5 text-xs text-text-secondary md:h-9" onChange={(event) => void updateOption(option, { color: event.target.value as ProjectStatusColor })} value={option.color}>
                    {COLORS.map((color) => <option key={color} value={color}>{color}</option>)}
                  </select>
                  <button aria-label={`${option.name}を削除`} className="grid h-11 w-11 shrink-0 place-items-center rounded-md text-text-muted hover:bg-hover hover:text-status-failed md:h-9 md:w-9" onClick={() => void removeOption(option)} type="button"><Trash2 aria-hidden className="h-4 w-4" /></button>
                </div>
              ))}
            </div>
            <div className="mt-4 flex gap-2">
              <input className="h-11 min-w-0 flex-1 rounded-md border border-border-default bg-primary px-3 py-2 text-sm text-text-primary outline-none focus:border-brand/60 md:h-10" onChange={(event) => setDraftName(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") void addOption() }} placeholder="新しいステータス名" value={draftName} />
              <button className="inline-flex h-11 items-center gap-2 rounded-md bg-brand px-3 text-sm font-semibold text-brand-foreground md:h-10 disabled:opacity-50" disabled={!draftName.trim() || saving} onClick={() => void addOption()} type="button">
                {saving ? <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> : <Plus aria-hidden className="h-4 w-4" />}
                追加
              </button>
            </div>
            {error && <p className="mt-3 text-sm text-status-failed" role="alert">{error}</p>}
          </section>
        </div>
      )}
    </>
  )
}
