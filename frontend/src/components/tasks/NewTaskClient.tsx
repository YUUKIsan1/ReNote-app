"use client"

import { ActionLabel } from "@/components/common/ActionFeedback"
import { ActionGlass } from "@/components/glass/Glass"
import { FormEvent, useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import {
  CalendarDays,
  FolderOpen,
  Link2,
  Plus,
  Save,
  Tag,
  X,
} from "lucide-react"
import { Drawer } from "@heroui/react/drawer"
import { createTask } from "@/lib/api/tasks"
import { QueuedOfflineError } from "@/lib/pwa/outbox"
import { taskPostCreatePath } from "@/lib/tasks/post-create-navigation"
import { SIMPLE_TASK_CREATE, simpleTaskCreatePayload } from "@/lib/tasks/simple-create"
import {
  emptyTaskCreateDraft,
  ensureTaskDraftEpoch,
  isTaskCreateDraftDirty,
  readTaskDraftSnapshot,
  type TaskCreateDraft,
  type TaskDraftVersion,
  taskDraftEpoch,
  writeTaskCreateDraft,
} from "@/lib/tasks/create-draft"
import { parseProjectView, projectViewPath } from "@/lib/projects/project-view"
import { TaskCreateStatus, taskCreateStatusMismatch, useTaskCreateStatus } from "@/components/tasks/TaskCreateStatus"
import type { ProjectStatusOption, Task } from "@/types/task"

// Only live requests survive client-side navigation. Reloading cannot
// leave an orphaned "submitting" flag in sessionStorage.
const pendingSaves = new Map<string, Promise<Task>>()

function taskSaveError(error: unknown) {
  return error instanceof Error && error.message ? error.message : "作業を作成できませんでした"
}

export function NewTaskClient({
  owner,
  fixedProjectId,
  projectName = "",
  statusOptions = [],
  onCreated,
}: {
  owner: string
  fixedProjectId: string
  projectName?: string
  statusOptions?: ProjectStatusOption[]
  onCreated?: (task: Task) => void
}) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const returnView = parseProjectView(searchParams.get("view"))
  const [title, setTitle] = useState("")
  const [sourceMemoText, setSourceMemoText] = useState("")
  const [timeBudgetMinutes, setTimeBudgetMinutes] = useState(SIMPLE_TASK_CREATE.timeBudgetMinutes)
  const { statusValue, setStatusValue, fields, valid, selectProps } = useTaskCreateStatus(statusOptions)
  const [scheduledAt, setScheduledAt] = useState("")
  const [checklistRows, setChecklistRows] = useState<Array<{ id: number; text: string }>>([])
  const [labels, setLabels] = useState<string[]>([])
  const [externalUrl, setExternalUrl] = useState("")
  const [labelDraft, setLabelDraft] = useState("")
  const [submitting, setSubmitting] = useState(false)
  const [resumingSave, setResumingSave] = useState(false)
  const saving = submitting || resumingSave
  const [error, setError] = useState<string | null>(null)
  const [draftEpoch, setDraftEpoch] = useState<string | null>()
  const draftHydrated = draftEpoch !== undefined
  const formId = useId()
  const saveInFlight = useRef(false)
  const version = useRef<TaskDraftVersion | undefined>(undefined)
  const skipWrite = useRef(false)
  const nextChecklistId = useRef(0)
  const errorRef = useRef<HTMLParagraphElement>(null)

  // A previous account's save may finish after the form has been replaced.
  useLayoutEffect(() => () => {
    saveInFlight.current = false
  }, [])

  useEffect(() => {
    if (!error) return
    errorRef.current?.focus({ preventScroll: true })
    errorRef.current?.scrollIntoView({ behavior: "instant", block: "center" })
  }, [error])

  useEffect(() => {
    let active = true
    function populate(draft: TaskCreateDraft) {
      setTitle(draft.title)
      setSourceMemoText(draft.sourceMemoText)
      setTimeBudgetMinutes(draft.timeBudgetMinutes)
      setStatusValue(draft.statusValue)
      setScheduledAt(draft.scheduledAt)
      setLabels(draft.labels)
      setChecklistRows(draft.checklist.map(text => ({ id: nextChecklistId.current++, text })))
      setExternalUrl(draft.externalUrl)
      setLabelDraft(draft.labelDraft)
    }

    const frame = window.requestAnimationFrame(() => {
      const epoch = ensureTaskDraftEpoch()
      const saved = epoch === null ? null : readTaskDraftSnapshot(owner)
      setDraftEpoch(epoch)
      if (!saved || saved.draft.projectId !== fixedProjectId) return

      populate(saved.draft)
      const restored = saved.version
      version.current = restored
      // Only legacy drafts need their first version assigned on hydration.
      skipWrite.current = !!restored
      const pending = restored && pendingSaves.get(restored.key)
      if (!pending) return

      setResumingSave(true)
      function finish(message: string | null) {
        if (!active || version.current !== restored || taskDraftEpoch() !== epoch) return
        setResumingSave(false)
        if (message !== null) {
          setError(message)
          return
        }
        version.current = undefined
        skipWrite.current = true
        populate(emptyTaskCreateDraft(fixedProjectId))
      }
      void pending.then(
        () => finish(null),
        error => finish(error instanceof QueuedOfflineError ? null : taskSaveError(error)),
      )
    })

    return () => {
      active = false
      window.cancelAnimationFrame(frame)
    }
  }, [fixedProjectId, owner, setStatusValue])

  // Changing the return destination alone is not an edit.
  const draftView = useEffectEvent(() => returnView)
  useLayoutEffect(() => {
    if (draftEpoch === undefined) return
    if (skipWrite.current) {
      skipWrite.current = false
      return
    }
    version.current = writeTaskCreateDraft(
      {
        ...emptyTaskCreateDraft(fixedProjectId, draftView()),
        title,
        sourceMemoText,
        timeBudgetMinutes,
        statusValue,
        scheduledAt,
        labels,
        checklist: checklistRows.map(row => row.text),
        externalUrl,
        labelDraft,
      },
      owner,
      undefined,
      draftEpoch,
    )
    setResumingSave(false)
  }, [
    draftEpoch,
    checklistRows,
    externalUrl,
    fixedProjectId,
    owner,
    labelDraft,
    labels,
    scheduledAt,
    statusValue,
    sourceMemoText,
    timeBudgetMinutes,
    title,
  ])

  function normalizedLabels() {
    const pendingLabel = labelDraft.trim().slice(0, 24)
    return [...labels, ...(pendingLabel ? [pendingLabel] : [])]
      .filter((label, index, items) => items.indexOf(label) === index)
      .slice(0, 8)
  }

  function commitLabel() {
    const next = labelDraft.trim().slice(0, 24)
    if (!next || labels.includes(next) || labels.length >= 8) {
      setLabelDraft("")
      return
    }
    setLabels((current) => [...current, next])
    setLabelDraft("")
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saveInFlight.current || !draftHydrated || !valid || !title.trim()) return

    // A storage-disabled form has no restored data and still allows online creation.
    const isCurrent = () => draftEpoch === null || draftEpoch === taskDraftEpoch()
    if (!isCurrent()) return
    const submitted = version.current
    if (resumingSave || (submitted && pendingSaves.has(submitted.key))) return
    saveInFlight.current = true
    setSubmitting(true)
    setError(null)

    try {
      const request = createTask({
        ...fields,
        ...simpleTaskCreatePayload({
          title,
          sourceMemoText,
          timeBudgetMinutes,
          scheduledAt,
          projectId: fixedProjectId,
          externalUrl,
          labels: normalizedLabels(),
          checklist: checklistRows.map(row => row.text),
        }),
      }, owner)
      if (submitted) pendingSaves.set(submitted.key, request)
      const task = await request
      submitted?.clear()
      if (!saveInFlight.current || !isCurrent()) return
      if (onCreated) {
        onCreated(task)
        saveInFlight.current = false
        setSubmitting(false)
      } else {
        router.push(taskPostCreatePath(task, {
          view: returnView,
          statusMismatch: taskCreateStatusMismatch(fields, task),
        }))
      }
    } catch (submitError) {
      if (submitError instanceof QueuedOfflineError) {
        submitted?.clear()
        if (saveInFlight.current && isCurrent()) router.push(cancelHref)
        return
      }
      if (!saveInFlight.current || !isCurrent()) return
      saveInFlight.current = false
      setSubmitting(false)
      setError(taskSaveError(submitError))
    } finally {
      if (submitted) pendingSaves.delete(submitted.key)
    }
  }

  const cancelHref = projectViewPath(fixedProjectId, returnView)

  const dirty = isTaskCreateDraftDirty({
    ...emptyTaskCreateDraft(fixedProjectId, returnView),
    title, sourceMemoText, timeBudgetMinutes, statusValue, scheduledAt, labels,
    checklist: checklistRows.map(row => row.text), externalUrl, labelDraft,
  })
  function addChecklistRow() {
    const row = { id: nextChecklistId.current++, text: "" }
    setChecklistRows(items => items.length < 20 ? [...items, row] : items)
  }
  const close = () => { if (!saveInFlight.current) router.replace(cancelHref) }
  const control = "min-h-12 rounded-lg border border-border-default bg-card px-3 text-base text-text-primary outline-none focus:border-brand focus:ring-2 focus:ring-brand/20"

  if (!draftHydrated) return null

  return (
    <Drawer isOpen onOpenChange={(open) => { if (!open) close() }}>
      <Drawer.Backdrop className="bg-primary/70 backdrop-blur-sm" isDismissable={draftHydrated && !submitting && !dirty} isKeyboardDismissDisabled={submitting}>
        <Drawer.Content placement="bottom" className="mx-auto w-full max-w-2xl">
          <Drawer.Dialog aria-label="新規タスク" className="flex max-h-[90dvh] min-h-0 flex-col overflow-hidden rounded-t-lg border border-border-default bg-card text-text-primary shadow-2xl md:mb-6 md:rounded-lg">
            <Drawer.Handle />
            <Drawer.Header className="relative flex min-h-16 shrink-0 items-center justify-center border-b border-border-default px-4">
              <button className="action-secondary absolute left-4 max-[360px]:left-1" disabled={submitting} onClick={close} type="button">キャンセル</button>
              <Drawer.Heading className="text-base font-semibold">新規タスク</Drawer.Heading>
            </Drawer.Header>
            <form aria-busy={saving} className="flex min-h-0 flex-1 flex-col" id={formId} onKeyDown={(event) => {
              if (event.key === "Enter" && event.target instanceof HTMLInputElement && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) event.preventDefault()
            }} onSubmit={handleSubmit}>
              <Drawer.Body className="min-h-0 space-y-4 overflow-y-auto p-4">
                <p className="inline-flex max-w-full items-center gap-2 rounded-lg bg-sidebar-active px-3 py-2 text-sm text-brand"><FolderOpen aria-hidden className="h-4 w-4 shrink-0" /><span className="break-words">{projectName || "このプロジェクト"}</span></p>
                {error && <p className="rounded-lg border border-status-failed/30 bg-status-failed/10 p-4 text-sm text-status-failed" ref={errorRef} role="alert" tabIndex={-1}>{error}</p>}
                <fieldset className="min-w-0 space-y-4" disabled={submitting}>
                  <div className="space-y-3 rounded-lg border border-border-default bg-primary p-4">
                    <label className="block"><span className="sr-only">タイトル</span><input autoFocus className="min-h-12 w-full border-b border-border-default bg-transparent text-lg font-semibold text-text-primary outline-none placeholder:text-text-muted focus:border-brand" id="project-task-title" name="title" onChange={event => setTitle(event.target.value)} placeholder={SIMPLE_TASK_CREATE.titlePlaceholder} required type="text" value={title} /></label>
                    <label className="block"><span className="sr-only">説明</span><textarea className="min-h-28 w-full resize-y bg-transparent text-base leading-6 text-text-primary outline-none placeholder:text-text-muted focus:ring-2 focus:ring-brand/20" name="source_memo" onChange={event => setSourceMemoText(event.target.value)} placeholder="説明を追加（任意）" value={sourceMemoText} /></label>
                  </div>
                  <div className="grid min-w-0 grid-cols-1 gap-4 rounded-lg border border-border-default p-4 max-[360px]:px-2 sm:grid-cols-2">
                    <TaskCreateStatus {...selectProps} />
                    <div className="min-w-0 space-y-2">
                      <label className="flex items-center gap-2 text-sm text-text-secondary" htmlFor="project-task-schedule"><CalendarDays aria-hidden className="h-4 w-4" />期日 / 時間</label>
                      <input className={`${control} min-w-0 w-full max-[360px]:px-2`} id="project-task-schedule" name="scheduled_at" onChange={event => setScheduledAt(event.target.value)} type="datetime-local" value={scheduledAt} />
                    </div>
                  </div>
                  <section aria-label="サブタスク" className="space-y-2 rounded-lg border border-border-default p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-sm font-medium text-text-secondary">サブタスク <span className="text-xs text-text-muted">{checklistRows.filter(row => row.text.trim()).length}件</span></h3><button className="action-secondary action-compact" disabled={checklistRows.length >= 20} onClick={addChecklistRow} type="button"><Plus aria-hidden className="h-4 w-4" />項目追加</button></div>
                    {checklistRows.map((item, index) => <div className="flex min-w-0 items-center gap-2" key={item.id}><input aria-label={`サブタスク${index + 1}`} className={`${control} min-w-0 flex-1`} maxLength={120} name={`checklist-${index}`} onChange={event => setChecklistRows(items => items.map(row => row.id === item.id ? { ...row, text: event.target.value } : row))} placeholder="項目を入力" value={item.text} /><button aria-label={`サブタスク${index + 1}を削除`} className="action-icon-danger shrink-0" onClick={() => setChecklistRows(items => items.filter(row => row.id !== item.id))} type="button"><X aria-hidden className="h-4 w-4" /></button></div>)}
                    <p className="text-xs text-text-muted">最大20件・各120文字。項目の追加・保存ができます。</p>
                  </section>
                  <details className="rounded-lg border border-border-default p-4"><summary className="min-h-12 cursor-pointer py-3 text-sm text-text-secondary">その他（リンク・ラベル）</summary><div className="space-y-3 pt-3">
                    <label className="block space-y-2 text-sm text-text-secondary"><span className="flex items-center gap-2"><Link2 aria-hidden className="h-4 w-4" />リンク</span><input className={`${control} w-full`} name="external_url" onChange={event => setExternalUrl(event.target.value)} placeholder="https://…" type="url" value={externalUrl} /></label>
                    <label className="block space-y-2 text-sm text-text-secondary"><span className="flex items-center gap-2"><Tag aria-hidden className="h-4 w-4" />ラベル</span><input className={`${control} w-full`} disabled={labels.length >= 8} maxLength={24} onBlur={commitLabel} onChange={event => setLabelDraft(event.target.value.replace(",", ""))} onKeyDown={event => { if (event.key === "Enter" || event.key === ",") { event.preventDefault(); commitLabel() } }} placeholder="入力してEnter" value={labelDraft} /></label>
                    {labels.map(label => <button aria-label={`${label} を外す`} className="mr-2 inline-flex min-h-12 items-center gap-2 rounded-lg bg-sidebar-active px-3 text-sm text-text-secondary" key={label} onClick={() => setLabels(items => items.filter(item => item !== label))} type="button">{label}<X aria-hidden className="h-4 w-4" /></button>)}
                  </div></details>
                </fieldset>
              </Drawer.Body>
              <Drawer.Footer className="shrink-0 border-t border-border-default bg-card p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
                <button
                  aria-busy={saving}
                  data-glass-host=""
                  className="action-primary glass-action w-full"
                  disabled={saving || !draftHydrated || !valid || !title.trim()}
                  type="submit"
                >
                  <ActionGlass /><ActionLabel busy={saving} pendingText="追加中…" icon={<Save aria-hidden className="h-4 w-4" />}>タスクを追加する</ActionLabel>
                </button>
              </Drawer.Footer>
            </form>
          </Drawer.Dialog>
        </Drawer.Content>
      </Drawer.Backdrop>
    </Drawer>
  )
}
