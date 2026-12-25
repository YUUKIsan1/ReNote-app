"use client"

import { ActionLabel } from "@/components/common/ActionFeedback"
import { useState } from "react"
import { hasProjectCompletionState } from "@/lib/projects/overview-summary"
import { useProjectDetail } from "./ProjectDetailProvider"

export function ProjectCompletionControl() {
  const detail = useProjectDetail()
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const project = detail.project
  if (!project || project.role !== "owner" || !hasProjectCompletionState(project.completed_at)) return null
  const completed = project.completed_at !== null

  async function save() {
    if (saving) return
    setSaving(true)
    setMessage(null)
    setFailed(false)
    try {
      await detail.saveProject({ completed: !completed })
      setMessage(completed ? "プロジェクトを再開しました" : "プロジェクトを完了しました")
    } catch {
      setFailed(true)
      setMessage("保存できませんでした。状態を確認して、もう一度お試しください。")
    } finally {
      setSaving(false)
    }
  }

  return <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
    {message && <p role={failed ? "alert" : "status"} className={`text-sm ${failed ? "text-status-failed" : "text-text-secondary"}`}>{message}</p>}
    <button aria-busy={saving} className={completed ? "action-secondary shrink-0" : "action-primary shrink-0"} disabled={saving} onClick={() => void save()} type="button"><ActionLabel busy={saving} pendingText="保存中…">{completed ? "再開する" : "✓ 完了"}</ActionLabel></button>
  </div>
}
