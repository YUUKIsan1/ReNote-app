"use client"

import { LoadingRows } from "@/components/common/LoadingRows"
import { ActionLabel, ActionSpinner } from "@/components/common/ActionFeedback"
import { ActionGlass } from "@/components/glass/Glass"
import { useCallback, useEffect, useId, useRef, useState } from "react"
import Link from "next/link"
import { useRouter, useSearchParams } from "next/navigation"
import type { MouseEvent as ReactMouseEvent, ReactNode } from "react"
import {
  ArrowLeft,
  CalendarDays,
  CircleCheck,
  CircleDot,
  CheckSquare,
  Clock,
  FolderKanban,
  Link2,
  Pencil,
  Plus,
  Save,
  Tag,
  Trash2,
  X,
} from "lucide-react"
import { useConfirmDialog } from "@/components/common/ConfirmDialogProvider"
import { PageLoading } from "@/components/common/PageLoading"
import { BotRequestPanel } from "@/components/bot/BotRequestPanel"
import { TaskStatusBadge } from "@/components/tasks/TaskStatusBadge"
import { useTaskDetailCloseGuard } from "@/components/tasks/TaskDetailDialog"
import { DOCUMENT_POPUP_PARAM, documentIdFromUrl, openPopupHref, TASK_POPUP_PARAM, taskIdFromUrl } from "@/lib/navigation/entity-popup"
import { ApiException } from "@/lib/api/client"
import { fetchProject } from "@/lib/api/projects"
import { deleteTask, fetchTask, transitionTask, updateTask } from "@/lib/api/tasks"
import { dropVisitedEntity, recordEntityVisit } from "@/lib/last-visited"
import { trackProjectRevisited } from "@/lib/product-events"
import { completedWeekdayLabel } from "@/lib/home/today-tasks"
import { parseProjectView, projectViewPath } from "@/lib/projects/project-view"
import { STANDARD_STATUSES, TASK_STATUS_LABELS } from "@/lib/tasks/standard-statuses"
import { taskStatusSelectValue } from "@/lib/tasks/status-select"
import { serializeTaskScheduledAt } from "@/lib/tasks/scheduled-at"
import type { ProjectStatusOption, Task, TaskStatus } from "@/types/task"

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "未設定"

  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso

  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()} ${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`
}

function toDateTimeInputValue(iso: string | null | undefined): string {
  if (!iso) return ""

  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ""

  const yyyy = date.getFullYear()
  const mm = String(date.getMonth() + 1).padStart(2, "0")
  const dd = String(date.getDate()).padStart(2, "0")
  const hh = String(date.getHours()).padStart(2, "0")
  const mi = String(date.getMinutes()).padStart(2, "0")
  return `${yyyy}-${mm}-${dd}T${hh}:${mi}`
}

function safeWorkReturnPath(value: string | null): string | null {
  if (!value) return null

  try {
    const base = "http://renote.local"
    const url = new URL(value, base)
    if (url.origin !== base || url.pathname !== "/tasks") return null
    return `${url.pathname}${url.search}`
  } catch {
    return null
  }
}

type TaskDetailClientProps = {
  initialTask?: Task
  onClose?: () => void
  presentation?: "page" | "popup"
  taskId: string
}

export function TaskDetailClient(props: TaskDetailClientProps) {
  return <TaskDetailContent key={props.taskId} {...props} />
}

function TaskDetailContent({
  initialTask,
  onClose,
  presentation = "page",
  taskId,
}: TaskDetailClientProps) {
  const popup = presentation === "popup"
  const router = useRouter()
  const confirmDelete = useConfirmDialog()
  const searchParams = useSearchParams()
  const returnView = parseProjectView(searchParams.get("view"))
  const workReturnPath = safeWorkReturnPath(searchParams.get("return_to"))
  const [task, setTask] = useState<Task | null>(initialTask ?? null)
  const [botSection, setBotSection] = useState<"request" | "history">("request")
  const [statusOptions, setStatusOptions] = useState<ProjectStatusOption[]>([])
  const [statusOptionsFor, setStatusOptionsFor] = useState<string | null>(null)
  const [loading, setLoading] = useState(!initialTask)
  const [pendingAction, setPendingAction] = useState<"details" | "budget" | "metadata" | "delete" | null>(null)
  const submitting = pendingAction !== null
  const [labelEditorOpen, setLabelEditorOpen] = useState(false)
  const [labelText, setLabelText] = useState("")
  const [scheduledAt, setScheduledAt] = useState(toDateTimeInputValue(initialTask?.scheduled_at))
  const [timeBudgetMinutes, setTimeBudgetMinutes] = useState(String(initialTask?.time_budget_minutes ?? 30))
  const [budgetSaved, setBudgetSaved] = useState(false)
  const [metadataErrors, setMetadataErrors] = useState<{ schedule: string | null; budget: string | null }>({ schedule: null, budget: null })
  const metadataErrorId = useId()
  const metadataSaveInFlight = useRef(false)
  const metadataEdited = useRef({ schedule: false, budget: false })
  const [externalUrl, setExternalUrl] = useState(initialTask?.external_url ?? "")
  const [objective, setObjective] = useState(initialTask?.objective ?? "")
  const [objectiveDirty, setObjectiveDirty] = useState(false)
  const [objectiveSaving, setObjectiveSaving] = useState(false)
  const [description, setDescription] = useState(initialTask?.description ?? "")
  const [descriptionDirty, setDescriptionDirty] = useState(false)
  const [descriptionSaving, setDescriptionSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [statusDraft, setStatusDraft] = useState<{ value: string; status: TaskStatus; optionId: string | null } | null>(null)
  const [detailsSaving, setDetailsSaving] = useState(false)
  const [statusError, setStatusError] = useState<string | null>(null)
  const [saveMessage, setSaveMessage] = useState<string | null>(null)
  const navigationPending = useRef(false)
  const taskReadGeneration = useRef(0)
  const statusErrorRef = useRef<HTMLParagraphElement>(null)
  const savedStatusValue = task ? taskStatusSelectValue(task, task.project_id ? statusOptions : []) : ""
  const statusDirty = statusDraft !== null && statusDraft.value !== savedStatusValue
  const scheduleDirty = task !== null && scheduledAt !== toDateTimeInputValue(task.scheduled_at)
  const budgetDirty = task !== null && timeBudgetMinutes !== String(task.time_budget_minutes)
  const statusOptionsPending = Boolean(task?.project_id && statusOptionsFor !== task.project_id)
  const canClose = useCallback(() => {
    if (metadataSaveInFlight.current) return false
    if (!statusDirty && !scheduleDirty && !budgetDirty) return true
    return confirmDelete({
      title: scheduleDirty || budgetDirty ? "未保存の変更を破棄しますか？" : "未保存のステータス変更を破棄しますか？",
      description: scheduleDirty || budgetDirty ? "ステータスと期限はまとめて保存できます。目安は別に保存してください。" : "選択したステータスはまだ保存されていません。変更を残すには、戻って「ステータスと期限を保存」を押してください。",
      confirmLabel: "破棄して閉じる",
    })
  }, [confirmDelete, statusDirty, scheduleDirty, budgetDirty])
  const requestDialogClose = useTaskDetailCloseGuard(canClose, submitting)
  const applyTaskUpdate = useCallback((updated: Task) => {
    setTask(updated)
    setStatusDraft((draft) => draft && draft.status === updated.status && draft.optionId === (updated.status_option?.id ?? null) ? draft : null)
    setSaveMessage(null)
    setStatusError(null)
  }, [setTask, setStatusDraft, setSaveMessage, setStatusError])

  async function navigateAway(href: string): Promise<boolean> {
    if (navigationPending.current) return false
    navigationPending.current = true
    try {
      if (!await (requestDialogClose ? requestDialogClose() : canClose())) return false
      if (!requestDialogClose) onClose?.()
      router.push(href)
      return true
    } finally { navigationPending.current = false }
  }

  function handleInternalNavigation(event: ReactMouseEvent<HTMLDivElement>) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    const anchor = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null
    if (!anchor || (anchor.target && anchor.target !== "_self") || anchor.hasAttribute("download")) return
    const url = new URL(anchor.href, window.location.href)
    if (url.origin !== window.location.origin) return
    event.preventDefault()
    event.stopPropagation()
    const linkedTaskId = popup ? taskIdFromUrl(url, window.location.origin) : null
    const linkedDocumentId = popup ? documentIdFromUrl(url, window.location.origin) : null
    void navigateAway(linkedTaskId ? openPopupHref(window.location.href, TASK_POPUP_PARAM, linkedTaskId)
      : linkedDocumentId ? openPopupHref(window.location.href, DOCUMENT_POPUP_PARAM, linkedDocumentId)
      : `${url.pathname}${url.search}${url.hash}`)
  }
  useEffect(() => {
    if (!statusError) return
    statusErrorRef.current?.focus({ preventScroll: true })
    statusErrorRef.current?.scrollIntoView({ behavior: "instant", block: "center" })
  }, [statusError])

  useEffect(() => {
    let active = true
    const currentRead = ++taskReadGeneration.current

    fetchTask(taskId)
      .then((data) => {
        if (!active || currentRead !== taskReadGeneration.current) return
        applyTaskUpdate(data)
        if (!metadataEdited.current.schedule) setScheduledAt(toDateTimeInputValue(data.scheduled_at))
        if (!metadataEdited.current.budget) setTimeBudgetMinutes(String(data.time_budget_minutes))
        setExternalUrl(data.external_url ?? "")
        setObjective(data.objective ?? "")
        setObjectiveDirty(false)
        setDescription(data.description ?? "")
        setDescriptionDirty(false)
        setError(null)
        if (data.project_id) {
          recordEntityVisit(data.project_id, "task", data.id)
          trackProjectRevisited(data.project_id)
        }
      })
      .catch((fetchError: unknown) => {
        if (currentRead !== taskReadGeneration.current) return
        if (active && fetchError instanceof ApiException && fetchError.status === 404) {
          dropVisitedEntity("task", taskId)
        }
        if (active) setError(fetchError instanceof Error ? fetchError.message : "タスクを取得できませんでした")
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => {
      active = false
    }
  }, [taskId, applyTaskUpdate])

  useEffect(() => {
    if (!task?.project_id) return

    let active = true
    fetchProject(task.project_id)
      .then((project) => {
        if (active) setStatusOptions(project.status_options)
      })
      .catch(() => {
        if (active) setStatusOptions([])
      })
      .finally(() => { if (active) setStatusOptionsFor(task.project_id) })

    return () => {
      active = false
    }
  }, [task?.project_id])

  async function saveStatusAndSchedule() {
    if (!task || submitting || metadataSaveInFlight.current || (!statusDirty && !scheduleDirty)) return
    if (statusDirty && statusOptionsPending) return

    const option = statusDirty && task.project_id ? statusOptions.find(item => item.id === statusDraft.value) : undefined
    if (statusDirty && task.project_id && statusOptions.length > 0 && !option) {
      setStatusError("ステータスを選び直してから保存してください")
      return
    }
    const expectedStatus = statusDirty ? option?.canonical_status ?? (statusDraft.value as TaskStatus) : null
    taskReadGeneration.current += 1
    metadataSaveInFlight.current = true
    setDetailsSaving(true)
    setPendingAction("details")
    setStatusError(null)
    setSaveMessage(null)
    setMetadataErrors(current => ({ ...current, schedule: null }))
    let scheduleError = scheduleDirty
    try {
      const deadline = scheduleDirty ? serializeTaskScheduledAt(scheduledAt) || null : undefined
      scheduleError = !statusDirty
      const updated = expectedStatus
        ? await transitionTask(task.id, expectedStatus, option?.id, deadline, task, option)
        : await updateTask(task.id, { scheduled_at: scheduledAt })
      if (!updated || updated.id !== task.id) throw new Error("保存後のタスクを確認できませんでした。再読み込みして確認してください。")
      if (expectedStatus && (updated.status !== expectedStatus || (option && updated.status_option?.id !== option.id))) {
        throw new Error("保存後のステータスを確認できませんでした。再読み込みして確認してください。")
      }
      if (deadline !== undefined && (deadline ? Date.parse(updated.scheduled_at ?? "") !== Date.parse(deadline) : Boolean(updated.scheduled_at))) {
        scheduleError = true
        if (expectedStatus) {
          // An older Worker can apply the transition but ignore scheduled_at.
          // Keep the deadline draft and retry only the field that is still dirty.
          applyTaskUpdate(updated)
          setStatusDraft(null)
          throw new Error("ステータスは保存されました。期限が反映されていません。もう一度保存してください。")
        }
        throw new Error("保存後の期限を確認できませんでした。再読み込みして確認してください。")
      }
      applyTaskUpdate(updated)
      setStatusDraft(null)
      metadataEdited.current.schedule = false
      setScheduledAt(toDateTimeInputValue(updated.scheduled_at))
      if (updated.offline_pending) { setSaveMessage("送信待ちです"); return }
      setSaveMessage(statusDirty && scheduleDirty ? "ステータスと期限を保存しました" : statusDirty ? "ステータスを保存しました" : "期限を保存しました")
      router.refresh()
    } catch (updateError) {
      const message = updateError instanceof Error ? updateError.message : "変更を保存できませんでした"
      if (scheduleError) setMetadataErrors(current => ({ ...current, schedule: message }))
      else setStatusError(message)
    } finally {
      metadataSaveInFlight.current = false
      setDetailsSaving(false)
      setPendingAction(null)
    }
  }

  async function updateMetadata(input: { labels?: string[]; time_budget_minutes?: number; external_url?: string | null }): Promise<boolean> {
    if (!task || submitting || metadataSaveInFlight.current) return false

    const field = input.time_budget_minutes !== undefined ? "budget" : null
    if (field) setMetadataErrors(current => ({ ...current, [field]: null }))
    metadataSaveInFlight.current = true
    taskReadGeneration.current += 1
    setPendingAction(field ?? "metadata")
    setBudgetSaved(false)
    setError(null)
    try {
      const updated = await updateTask(task.id, input)
      if (!updated || updated.id !== task.id) throw new Error("保存後のタスクを確認できませんでした。再読み込みして確認してください。")
      if (input.time_budget_minutes !== undefined) {
        if (updated.time_budget_minutes !== input.time_budget_minutes) throw new Error("保存後の目安を確認できませんでした。再読み込みして確認してください。")
        metadataEdited.current.budget = false
        setBudgetSaved(true)
      }
      applyTaskUpdate(updated)
      if (!metadataEdited.current.schedule) setScheduledAt(toDateTimeInputValue(updated.scheduled_at))
      if (!metadataEdited.current.budget) setTimeBudgetMinutes(String(updated.time_budget_minutes))
      setExternalUrl(updated.external_url ?? "")
      router.refresh()
      return true
    } catch (updateError) {
      const message = updateError instanceof Error ? updateError.message : "タスクを更新できませんでした"
      if (field) setMetadataErrors(current => ({ ...current, [field]: message }))
      else setError(message)
      return false
    } finally {
      metadataSaveInFlight.current = false
      setPendingAction(null)
    }
  }

  async function saveTimeBudget() {
    const value = Number(timeBudgetMinutes)
    if (!Number.isInteger(value) || value < 1 || value > 2_147_483_647) {
      setMetadataErrors(current => ({ ...current, budget: "目安は1以上の整数で入力してください" }))
      return
    }
    await updateMetadata({ time_budget_minutes: value })
  }

  async function saveDescription() {
    if (!task || !descriptionDirty || descriptionSaving) return
    const nextValue = description.trim()
    if (nextValue === (task.description ?? "").trim()) {
      setDescriptionDirty(false)
      return
    }

    setDescriptionSaving(true)
    setError(null)
    try {
      const updated = await updateTask(task.id, { description: nextValue })
      setTask((current) => current ? { ...current, description: updated.description } : updated)
      setDescription(updated.description ?? "")
      setDescriptionDirty(false)
      router.refresh()
    } catch (updateError) {
      setError(updateError instanceof Error ? updateError.message : "タスクを更新できませんでした")
    } finally {
      setDescriptionSaving(false)
    }
  }

  async function saveObjective() {
    if (!task || !objectiveDirty || objectiveSaving) return
    const nextValue = objective.trim()
    if (nextValue === (task.objective ?? "").trim()) {
      setObjectiveDirty(false)
      return
    }

    setObjectiveSaving(true)
    setError(null)
    try {
      const updated = await updateTask(task.id, { objective: nextValue })
      setTask((current) => current ? { ...current, objective: updated.objective } : updated)
      setObjective(updated.objective ?? "")
      setObjectiveDirty(false)
      router.refresh()
    } catch (updateError) {
      setError(updateError instanceof Error ? updateError.message : "タスクを更新できませんでした")
    } finally {
      setObjectiveSaving(false)
    }
  }

  async function addLabel() {
    if (!task) return
    const label = labelText.trim()
    if (!label || task.labels.includes(label)) return

    const saved = await updateMetadata({ labels: [...task.labels, label] })
    if (!saved) return
    setLabelText("")
    setLabelEditorOpen(false)
  }

  async function removeLabel(label: string) {
    if (!task) return
    await updateMetadata({ labels: task.labels.filter((item) => item !== label) })
  }

  async function handleDelete() {
    if (!task) return
    const confirmed = await confirmDelete({
      title: "このタスクを削除しますか？",
      description: "タスクを削除しても、関連するドキュメントは残ります。",
    })
    if (!confirmed) return

    setPendingAction("delete")
    setError(null)
    try {
      await deleteTask(task.id)
      if (presentation === "popup") {
        onClose?.()
      } else {
        router.push(workReturnPath ?? (task.project_id ? projectViewPath(task.project_id, returnView) : "/"))
      }
      router.refresh()
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : "削除できませんでした")
      setPendingAction(null)
    }
  }

  if (loading) return <PageLoading label="タスクを読み込み中…" />

  if (error && !task) {
    return (
      <div className="mx-auto w-full max-w-5xl px-6 py-8 md:px-8">
        <div className="rounded-lg border border-status-failed/30 bg-status-failed/10 p-5 text-sm text-status-failed">
          {error}
        </div>
      </div>
    )
  }

  if (!task) return null

  const backHref = workReturnPath ?? (task.project_id ? projectViewPath(task.project_id, returnView) : "/")
  const projectStatusOptions = task.project_id ? statusOptions : []
  const statusValue = statusDraft?.value ?? savedStatusValue
  const scheduleSaved = Boolean(saveMessage && !detailsSaving && !statusDirty && !scheduleDirty)
  const statusAndSchedule = (
    <>
      <Property icon={popup ? CircleDot : undefined} label="ステータス">
        <select
          aria-label="ステータス"
          className={`h-11 min-w-0 w-full rounded-lg border border-border-default bg-card px-3 ${popup ? "text-base md:text-sm" : "md:h-9 text-sm"} font-medium text-text-primary outline-none transition-colors focus:border-brand/60 focus:ring-2 focus:ring-brand/20 disabled:cursor-not-allowed disabled:opacity-60`}
          disabled={submitting || statusOptionsPending}
          onChange={(event) => {
            setStatusDraft({ value: event.target.value, status: task.status, optionId: task.status_option?.id ?? null })
            setSaveMessage(null)
            setStatusError(null)
          }}
          value={statusValue}
        >
          {projectStatusOptions.length > 0 && statusValue === "" && (
            <option disabled value="">{TASK_STATUS_LABELS[task.status]}</option>
          )}
          {projectStatusOptions.length > 0
            ? projectStatusOptions.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)
            : STANDARD_STATUSES.map((status) => <option key={status.value} value={status.value}>{status.label}</option>)}
        </select>
        {statusOptionsPending && <LoadingRows label="ステータスを読み込み中…" rows={1} className="mt-2" />}
      </Property>

      <Property icon={CalendarDays} label="期限">
        <input
          aria-label="期限"
          aria-invalid={Boolean(metadataErrors.schedule)}
          aria-describedby={metadataErrors.schedule ? `${metadataErrorId}-schedule` : undefined}
          className="h-11 min-w-0 w-full rounded-lg border border-border-default bg-card px-3 text-base text-text-primary outline-none transition-colors focus:border-brand/60 focus:ring-2 focus:ring-brand/20 disabled:cursor-not-allowed disabled:opacity-60"
          disabled={submitting}
          onChange={(event) => { metadataEdited.current.schedule = true; setScheduledAt(event.target.value); setSaveMessage(null); setMetadataErrors(current => ({ ...current, schedule: null })) }}
          type="datetime-local"
          value={scheduledAt}
        />
        {metadataErrors.schedule && <p id={`${metadataErrorId}-schedule`} className="mt-2 text-sm text-status-failed" role="alert">{metadataErrors.schedule}</p>}
        <button
          aria-busy={detailsSaving}
          data-glass-host=""
          aria-label="ステータスと期限を保存"
          className="action-primary glass-action mt-3 w-full"
          disabled={submitting || (statusDirty && statusOptionsPending) || (!statusDirty && !scheduleDirty)}
          onClick={() => void saveStatusAndSchedule()}
          type="button"
        >
          <ActionGlass /><ActionLabel busy={detailsSaving} pendingText="保存中…" icon={<Save aria-hidden className="h-4 w-4" />}>ステータスと期限を保存</ActionLabel>
        </button>
        <p className={`mt-2 flex items-center gap-1.5 text-xs ${scheduleSaved ? "text-brand-light" : "text-text-secondary"}`} role="status">
          {scheduleSaved && <CircleCheck aria-hidden className="h-4 w-4 shrink-0" />}
          {detailsSaving ? "保存しています" : statusDirty || scheduleDirty ? "未保存の変更があります" : saveMessage ?? formatDateTime(task.scheduled_at)}
        </p>
        {statusError && (
          <p className="mt-2 rounded-md border border-status-failed/30 bg-status-failed/10 p-3 text-sm text-status-failed" ref={statusErrorRef} role="alert" tabIndex={-1}>{statusError}</p>
        )}
      </Property>
    </>
  )

  return (
    <div data-popup-links={popup ? "self" : undefined} onClickCapture={handleInternalNavigation} className={`mx-auto w-full ${popup ? "px-4 py-4 sm:px-7 sm:py-6 [overflow-wrap:anywhere]" : "max-w-6xl px-6 py-8 md:px-8"}`}>
      {presentation === "page" && (
        <Link
          className="inline-flex h-11 items-center gap-2 rounded-md px-2 text-sm font-medium md:h-9 text-text-secondary transition-colors hover:bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
          href={backHref}
        >
          <ArrowLeft aria-hidden className="h-4 w-4" />
          タスク一覧へ戻る
        </Link>
      )}

      <header className={popup ? "" : "mt-5 border-b border-border-default pb-6"}>
        <div className={popup ? "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-2" : "flex flex-wrap items-start justify-between gap-4"}>
          <div className={popup ? "contents" : "min-w-0"}>
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <TaskStatusBadge option={task.status_option} status={task.status} />
              {task.project_name && (
                <span className="inline-flex h-7 min-w-0 max-w-full items-center gap-1.5 rounded-md border border-border-default px-2.5 text-xs font-medium text-text-secondary">
                  <FolderKanban aria-hidden className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{task.project_name}</span>
                </span>
              )}
              {task.status === "approved" && completedWeekdayLabel(task.approved_at) && (
                <span className="inline-flex h-7 items-center rounded-md border border-border-default px-2.5 text-xs font-medium text-text-secondary">
                  {completedWeekdayLabel(task.approved_at)}に消化
                </span>
              )}
            </div>
            <h1 className={`font-bold leading-tight text-text-primary ${popup ? "col-span-full row-start-2 text-xl tracking-tight sm:text-2xl" : "mt-4 max-w-4xl text-2xl sm:text-3xl"}`}>
              {task.title}
            </h1>
          </div>
          <div className={`flex shrink-0 items-center ${popup ? "col-start-2 row-start-1 gap-1" : "gap-2"}`}>
            <Link
              className="action-secondary action-compact"
              href={`/tasks/${task.id}/edit`}
            >
              <Pencil aria-hidden className="h-4 w-4" />
              編集
            </Link>
            <button
              aria-busy={pendingAction === "delete"}
              aria-label="タスクを削除"
              className="action-icon-danger"
              disabled={submitting}
              onClick={() => void handleDelete()}
              type="button"
            >
              {pendingAction === "delete" ? <ActionSpinner /> : <Trash2 aria-hidden className="h-4 w-4" />}
            </button>
          </div>
        </div>
      </header>
      <BotRequestPanel sourceId={task.id} sourceKind="task" status={task.status} section={botSection} onSectionChange={setBotSection} />
      {error && <p className="mt-4 text-sm text-status-failed" role="alert">{error}</p>}

      <div hidden={botSection === "history"}>
      <div className={popup
        ? "mt-5 grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_320px] lg:grid-rows-[auto_1fr] lg:gap-x-8"
        : "mt-8 grid gap-8 lg:grid-cols-[minmax(0,1fr)_280px] lg:gap-10"}>
        {popup && (
          <div
            role="group"
            aria-label="ステータスと期限"
            className="min-w-0 rounded-2xl border border-white/10 bg-white/[0.035] px-4 lg:col-start-2 [&>section:last-child]:border-0"
          >
            {statusAndSchedule}
          </div>
        )}
        <main className={popup ? "min-w-0 space-y-6 lg:col-start-1 lg:row-span-2 lg:row-start-1" : "min-w-0 space-y-8"}>
          <ContentSection title="目的">
            <p className="text-xs leading-5 text-text-secondary">
              このタスクで達成したいことを記入します。
            </p>
            <textarea
              aria-label="目的"
              className="mt-3 min-h-24 w-full resize-y rounded-lg border border-border-default bg-card px-3 py-3 text-base leading-7 text-text-primary outline-none md:text-sm md:leading-7 transition-colors placeholder:text-text-muted focus:border-brand/60 focus:ring-2 focus:ring-brand/20 disabled:cursor-not-allowed disabled:opacity-60"
              disabled={objectiveSaving}
              onBlur={() => void saveObjective()}
              onChange={(event) => {
                setObjective(event.target.value)
                setObjectiveDirty(true)
              }}
              placeholder="達成したいことを書く"
              value={objective}
            />
          </ContentSection>

          <ContentSection title="判断・問題・成果">
            <p className="text-xs leading-5 text-text-secondary">
              作業中に決めたことや課題、結果を記録します。プロジェクト全体の記録はドキュメントに残せます。
            </p>
            <textarea
              aria-label="判断・問題・成果"
              className="mt-3 min-h-40 w-full resize-y rounded-lg border border-border-default bg-card px-3 py-3 text-base leading-7 text-text-primary outline-none md:text-sm md:leading-7 transition-colors placeholder:text-text-muted focus:border-brand/60 focus:ring-2 focus:ring-brand/20 disabled:cursor-not-allowed disabled:opacity-60"
              disabled={descriptionSaving}
              onBlur={() => void saveDescription()}
              onChange={(event) => {
                setDescription(event.target.value)
                setDescriptionDirty(true)
              }}
              placeholder={"判断:\n問題:\n成果:"}
              value={description}
            />
          </ContentSection>

          {task.expected_output?.trim() && (
            <ContentSection title="完了条件">
              <p className="whitespace-pre-wrap text-sm leading-7 text-text-secondary">{task.expected_output}</p>
            </ContentSection>
          )}

          {task.checklist && task.checklist.length > 0 && (
            <ContentSection title="チェック項目">
              <ul className="divide-y divide-border-default border-y border-border-default">
                {task.checklist.map((item, index) => (
                  <li className="flex gap-3 py-3 text-sm leading-6 text-text-secondary" key={`${item}-${index}`}>
                    <CheckSquare aria-hidden className="mt-1 h-4 w-4 shrink-0 text-text-muted" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </ContentSection>
          )}
        </main>

        <aside className={popup ? "min-w-0 border-t border-border-default lg:border-0" : "space-y-0 border-t border-border-default pt-2 lg:border-t-0 lg:border-l lg:pl-6 lg:pt-0"}>
          {!popup && statusAndSchedule}

          <Property icon={FolderKanban} label="プロジェクト">
            {task.project_id && task.project_name ? (
              <Link className="text-sm font-medium text-text-secondary transition-colors hover:text-text-primary" href={projectViewPath(task.project_id)}>
                {task.project_name}
              </Link>
            ) : <p className="text-sm text-text-muted">未所属</p>}
          </Property>

          <Property icon={Link2} label="GitHub / 外部リンク">
            <input
              aria-label="GitHub / 外部リンク"
              className="h-11 w-full rounded-md border border-border-default bg-card px-3 md:h-9 text-sm text-text-primary outline-none transition-colors focus:border-brand/60 focus:ring-2 focus:ring-brand/20 disabled:cursor-not-allowed disabled:opacity-60"
              disabled={submitting}
              onBlur={(event) => {
                const nextValue = event.target.value.trim() || null
                if (nextValue !== (task.external_url ?? null)) {
                  void updateMetadata({ external_url: nextValue })
                }
              }}
              onChange={(event) => setExternalUrl(event.target.value)}
              placeholder="https://… （任意）"
              type="url"
              inputMode="url"
              value={externalUrl}
            />
            {task.external_url ? (
              <a
                className="mt-2 inline-flex break-all text-xs font-medium text-brand hover:underline"
                href={task.external_url}
                rel="noreferrer"
                target="_blank"
              >
                {task.external_url}
              </a>
            ) : (
              <p className="mt-2 text-xs text-text-muted">未設定</p>
            )}
          </Property>

          <Property icon={Clock} label="目安">
            <div className="flex items-center gap-2"><input aria-label="目安（分）" aria-invalid={Boolean(metadataErrors.budget)} aria-describedby={metadataErrors.budget ? `${metadataErrorId}-budget` : undefined} className="h-11 min-w-0 w-full rounded-md border border-border-default bg-card px-3 text-base text-text-primary outline-none focus:border-brand/60 focus:ring-2 focus:ring-brand/20 disabled:opacity-60" disabled={submitting} inputMode="numeric" min={1} max={2_147_483_647} onChange={(event) => { metadataEdited.current.budget = true; setTimeBudgetMinutes(event.target.value); setBudgetSaved(false); setMetadataErrors(current => ({ ...current, budget: null })) }} step={1} type="number" value={timeBudgetMinutes} /><span className="shrink-0 text-sm text-text-secondary">分</span></div>
            <button aria-busy={pendingAction === "budget"} aria-label="目安を保存" className="action-primary mt-3 w-full" disabled={submitting || !budgetDirty} onClick={() => void saveTimeBudget()} type="button"><ActionLabel busy={pendingAction === "budget"} pendingText="保存中…" icon={<Save aria-hidden className="h-4 w-4" />}>保存する</ActionLabel></button>
            {metadataErrors.budget && <p id={`${metadataErrorId}-budget`} className="mt-2 text-sm text-status-failed" role="alert">{metadataErrors.budget}</p>}
            <p className="mt-2 text-xs text-text-secondary" role="status">{budgetDirty ? "未保存の変更があります" : budgetSaved ? "目安を保存しました" : `${task.time_budget_minutes} 分`}</p>
          </Property>

          <Property icon={Tag} label="ラベル">
            <div className="flex flex-wrap gap-x-2 gap-y-3 md:gap-1.5">
              {task.labels.map((label) => (
                <span className="inline-flex h-9 min-w-0 max-w-full items-center gap-1 rounded-md border border-border-default bg-card px-2 text-xs md:h-7 font-medium text-text-secondary" key={label}>
                  <span className="min-w-0 truncate">{label}</span>
                  <button
                    aria-label={`${label} を外す`}
                    className="relative grid h-8 w-8 shrink-0 place-items-center text-text-muted transition-colors before:absolute before:-inset-1.5 before:content-[''] hover:text-text-primary disabled:cursor-not-allowed md:h-3 md:w-3"
                    disabled={submitting}
                    onClick={() => void removeLabel(label)}
                    type="button"
                  >
                    <X aria-hidden className="h-3 w-3" />
                  </button>
                </span>
              ))}
              <button
                className="action-secondary action-compact"
                onClick={() => setLabelEditorOpen((current) => !current)}
                type="button"
              >
                <Plus aria-hidden className="h-3.5 w-3.5" />
                追加
              </button>
            </div>
            {labelEditorOpen && (
              <form className="mt-3 flex gap-2" onSubmit={(event) => { event.preventDefault(); void addLabel() }}>
                <input
                  autoFocus
                  className="h-11 min-w-0 flex-1 rounded-md border border-border-default bg-card px-2.5 md:h-8 text-xs text-text-primary outline-none focus:border-brand/60"
                  disabled={submitting}
                  onChange={(event) => setLabelText(event.target.value)}
                  placeholder="ラベル名"
                  value={labelText}
                />
                <button className="action-primary action-compact" disabled={submitting || !labelText.trim()} type="submit">追加</button>
              </form>
            )}
          </Property>

        </aside>
      </div>
      </div>
    </div>
  )
}

function ContentSection({ children, title }: { children: ReactNode; title: string }) {
  return (
    <section>
      <h2 className="text-lg font-semibold text-text-primary">{title}</h2>
      <div className="mt-4">{children}</div>
    </section>
  )
}

function Property({
  children,
  icon: Icon,
  label,
}: {
  children: ReactNode
  icon?: typeof Tag
  label: string
}) {
  return (
    <section className="border-b border-border-default py-4">
      <h2 className="flex items-center gap-2 text-xs font-semibold text-text-secondary">
        {Icon && <Icon aria-hidden className="h-3.5 w-3.5" />}
        {label}
      </h2>
      <div className="mt-2">{children}</div>
    </section>
  )
}
