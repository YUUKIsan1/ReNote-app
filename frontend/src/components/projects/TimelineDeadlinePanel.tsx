"use client"

import Link from "next/link"
import { useState } from "react"
import { TaskDetailDialog, useTaskDetailCloseGuard } from "@/components/tasks/TaskDetailDialog"
import { TaskStatusBadge } from "@/components/tasks/TaskStatusBadge"
import { changeDeadlineDate, scheduledDay, shiftDeadline } from "@/lib/projects/timeline"
import type { ProjectTimelineProject, ProjectTimelineTask } from "@/types/project"

type Props = { task: ProjectTimelineTask; project: ProjectTimelineProject; saving: boolean; error: string | null; message: string | null; today: Date; onSave: (scheduledAt: string) => Promise<void>; onClose: () => void }
export function TimelineDeadlinePanel(props: Props) {
  return <TaskDetailDialog onClose={props.onClose} presentation="modal" size="compact" title="期限を調整"><DeadlineForm {...props} key={`${props.task.id}:${props.task.scheduled_at}`} /></TaskDetailDialog>
}
function DeadlineForm({ task, project, saving, error, message, today, onSave }: Props) {
  const [date, setDate] = useState(() => scheduledDay(task) ?? "")
  const [inputError, setInputError] = useState<string | null>(null)
  useTaskDetailCloseGuard(() => !saving, saving)
  function save(makeValue: () => string) {
    try { const value = makeValue(); setInputError(null); void onSave(value) }
    catch { setInputError("期限に有効な日付を入力してください。端末の時刻設定も確認してください。") }
  }
  const button = "action-secondary min-h-11"
  return <div className="space-y-4">
    <div><p className="break-words text-sm text-text-secondary">{project.name}</p><h2 className="mt-2 break-words text-lg font-semibold text-text-primary">{task.title}</h2><div className="mt-3"><TaskStatusBadge option={task.status_option} status={task.status} /></div></div>
    <p className="text-sm text-text-secondary">現在の期限: {task.scheduled_at ? new Date(task.scheduled_at).toLocaleString("ja-JP") : "未設定"}</p>
    <form onSubmit={event => { event.preventDefault(); save(() => changeDeadlineDate(task.scheduled_at,date)) }}>
      <label className="block text-sm font-medium text-text-primary" htmlFor="timeline-deadline">期限の日付</label>
      <div className="mt-2 flex w-full min-w-0 overflow-hidden rounded-lg border border-border-default bg-card focus-within:ring-2 focus-within:ring-brand">
        <input
          className="min-h-11 w-0 min-w-0 flex-1 appearance-none bg-transparent px-3 py-2.5 text-base leading-6 text-text-primary focus-visible:outline-none [&::-webkit-date-and-time-value]:text-left"
          disabled={saving}
          id="timeline-deadline"
          onChange={event => setDate(event.target.value)}
          type="date"
          value={date}
        />
      </div>
      <p className="mt-2 text-xs leading-5 text-text-muted">日付を変えても時刻は保たれます。期限未設定からは端末の時刻で0:00になります。</p>
      <button className="action-primary mt-3 min-h-11" data-action="save-deadline" disabled={saving || date === (scheduledDay(task) ?? "")} type="submit">{saving ? "保存しています…" : "期限を保存"}</button>
    </form>
    <div className="flex flex-wrap gap-2"><button className={button} data-action="plus-day" disabled={saving} onClick={() => save(() => shiftDeadline(task.scheduled_at,1,today))} type="button">+1日</button><button className={button} data-action="next-week" disabled={saving} onClick={() => save(() => shiftDeadline(task.scheduled_at,7,today))} type="button">翌週へ</button><button className={button} data-action="clear-deadline" disabled={saving || !task.scheduled_at} onClick={() => save(() => "")} type="button">期限を外す</button></div>
    {(error || inputError) && <p className="text-sm leading-6 text-status-failed" role="alert">{inputError ?? error}</p>}
    {message && <p className="text-sm text-status-approved" role="status">{message}</p>}
    <Link aria-disabled={saving || undefined} className={`${button} ${saving ? "pointer-events-none opacity-50" : ""}`} href={`/tasks/${encodeURIComponent(task.id)}`} onClick={event => { if (saving) event.preventDefault() }} tabIndex={saving ? -1 : undefined}>詳細を開く</Link>
  </div>
}
