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
import type { CreateTaskInput } from "@/lib/api/tasks"
import {
  failureFor,
  forgetFailure,
  pendingSaveFor,
  rememberFailure,
  saveTask,
  taskInputIssue,
  taskSaveError,
  type FailedSave,
  type PendingSave,
  type PreviousSave,
  type TaskFormError,
} from "@/lib/tasks/create-save"
import { QueuedOfflineError } from "@/lib/pwa/outbox"
import { taskPostCreatePath } from "@/lib/tasks/post-create-navigation"
import { SIMPLE_TASK_CREATE, simpleTaskCreatePayload } from "@/lib/tasks/simple-create"
import {
  clearEmptyTaskDraft,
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

function sameTask(first: CreateTaskInput, second: CreateTaskInput) {
  // Workers trims titles on save. Keep the original text in the form and draft.
  const comparable = (task: CreateTaskInput) => JSON.stringify({ ...task, title: task.title.trim() })
  return comparable(first) === comparable(second)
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
  const [previous, setPrevious] = useState<PreviousSave>()
  const retrying = previous?.state === "retrying"
  const saving = submitting || resumingSave
  const locked = submitting || retrying
  const [error, setError] = useState<TaskFormError | null>(null)
  const [draftEpoch, setDraftEpoch] = useState<string | null>()
  const draftHydrated = draftEpoch !== undefined
  const formId = useId()
  const saveInFlight = useRef(false)
  const version = useRef<TaskDraftVersion | undefined>(undefined)
  const resumed = useRef<PendingSave | undefined>(undefined)
  const skipWrite = useRef(false)
  const nextChecklistId = useRef(0)
  const errorRef = useRef<HTMLParagraphElement>(null)
  const linkDetails = useRef<HTMLDetailsElement>(null)

  // A previous account's save may finish after the form has been replaced.
  useLayoutEffect(() => () => {
    saveInFlight.current = false
  }, [])

  useEffect(() => {
    if (!error) return
    if (error.showLink && linkDetails.current) linkDetails.current.open = true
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
      const pending = pendingSaveFor(restored)
      if (!pending) {
        const failure = failureFor(restored)
        if (failure?.state === "current") setError(failure)
        else setPrevious(failure)
        return
      }

      resumed.current = pending
      setResumingSave(true)
      const finish = (failure?: { error: unknown }) => {
        if (!active || taskDraftEpoch() !== epoch) return
        resumed.current = undefined
        setResumingSave(false)
        // Keep the next draft and its focus. A failure still belongs to
        // this owner, login epoch and project even after the user edits.
        if (version.current?.key !== pending.version.key) {
          if (failure) setPrevious({
            state: "failed", input: pending.input, version: pending.version, issue: taskInputIssue(failure.error),
          })
          return
        }
        if (failure) {
          setError(taskSaveError(failure.error))
          return
        }
        version.current = undefined
        skipWrite.current = true
        populate(emptyTaskCreateDraft(fixedProjectId))
      }
      void pending.request.then(
        () => finish(),
        error => finish(error instanceof QueuedOfflineError ? undefined : { error }),
      )
    })

    return () => {
      active = false
      resumed.current = undefined
      window.cancelAnimationFrame(frame)
    }
  }, [fixedProjectId, owner, setStatusValue])

  const input: CreateTaskInput = {
    ...fields,
    ...simpleTaskCreatePayload({
      title, sourceMemoText, timeBudgetMinutes, scheduledAt, projectId: fixedProjectId,
      externalUrl, labels: normalizedLabels(), checklist: checklistRows.map(row => row.text),
    }),
  }

  // Empty checklist rows and whitespace around the title do not change the saved task.
  const matchesRequest = useEffectEvent((pending: PendingSave) => sameTask(input, pending.input))
  const failed = previous && "input" in previous ? previous : undefined
  const corrected = failed && correctedTask(failed)
  const editingPrevious = !!corrected && sameTask(input, corrected)
  // The user may keep editing, but leaving on a second successful submit
  // would take away the only place to resolve the first failure.
  const holdNext = resumingSave || (!!failed && !editingPrevious)

  // Changing the return destination alone is not an edit.
  const draftView = useEffectEvent(() => returnView)
  const hasUnresolvedSave = useEffectEvent(() => !!failed || resumingSave)
  useLayoutEffect(() => {
    if (draftEpoch === undefined) return
    if (skipWrite.current) {
      skipWrite.current = false
      return
    }
    const pending = resumed.current
    const unchanged = pending && matchesRequest(pending)
    if (unchanged && version.current?.key === pending.version.key) return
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
      hasUnresolvedSave(),
    )
    // A later remount of the edited draft still needs failure notifications.
    // Only a return to the submitted values makes it the version to clear.
    if (pending) {
      pending.editedKey = unchanged ? undefined : version.current?.key
      if (unchanged && version.current) pending.version = version.current
    }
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

  // A write invalidates the prior revision, so re-associate an unresolved
  // failure after edits. Discard and account changes clear the association.
  useLayoutEffect(() => {
    if (failed && !retrying && version.current && draftEpoch === taskDraftEpoch()) {
      rememberFailure(version.current.key, failed)
    }
  })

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
    if (holdNext || pendingSaveFor(submitted)) return
    if (editingPrevious) {
      forgetFailure()
      setPrevious(undefined)
    }
    saveInFlight.current = true
    setSubmitting(true)
    setError(null)

    try {
      const task = await saveTask(input, owner, submitted)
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
        if (saveInFlight.current && isCurrent()) router.push(cancelHref)
        return
      }
      if (!saveInFlight.current || !isCurrent()) return
      saveInFlight.current = false
      setSubmitting(false)
      setError(taskSaveError(submitError))
    }
  }

  function discardPrevious() {
    if (saveInFlight.current || draftEpoch !== taskDraftEpoch()) return
    forgetFailure()
    clearEmptyTaskDraft(version.current?.key)
    setPrevious(undefined)
  }

  async function retryPrevious() {
    if (!failed || editingPrevious || saveInFlight.current || draftEpoch !== taskDraftEpoch()) return
    const retry = correctedTask(failed)
    if (!retry) return
    saveInFlight.current = true
    forgetFailure()
    setPrevious({ ...failed, state: "retrying" })
    let result: PreviousSave
    try {
      await saveTask(retry, owner, failed.version, version.current?.key)
      result = { state: "saved" }
    } catch (error) {
      result = error instanceof QueuedOfflineError ? { state: "queued" }
        : { ...failed, state: "retryFailed", input: retry, issue: taskInputIssue(error) }
    }
    if (!saveInFlight.current || draftEpoch !== taskDraftEpoch()) return
    saveInFlight.current = false
    setPrevious(result)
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
      <Drawer.Backdrop className="bg-primary/70 backdrop-blur-sm" isDismissable={draftHydrated && !locked && !dirty} isKeyboardDismissDisabled={locked}>
        <Drawer.Content placement="bottom" className="mx-auto w-full max-w-2xl">
          <Drawer.Dialog aria-label="新規タスク" className="flex max-h-[90dvh] min-h-0 flex-col overflow-hidden rounded-t-lg border border-border-default bg-card text-text-primary shadow-2xl md:mb-6 md:rounded-lg">
            <Drawer.Handle />
            <Drawer.Header className="relative flex min-h-16 shrink-0 items-center justify-center border-b border-border-default px-4">
              <button className="action-secondary absolute left-4 max-[360px]:left-1" disabled={locked} onClick={close} type="button">キャンセル</button>
              <Drawer.Heading className="text-base font-semibold">新規タスク</Drawer.Heading>
            </Drawer.Header>
            <form aria-busy={saving} className="flex min-h-0 flex-1 flex-col" id={formId} onKeyDown={(event) => {
              if (event.key === "Enter" && event.target instanceof HTMLInputElement && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) event.preventDefault()
            }} onSubmit={handleSubmit}>
              <Drawer.Body className="min-h-0 space-y-4 overflow-y-auto p-4">
                <p className="inline-flex max-w-full items-center gap-2 rounded-lg bg-sidebar-active px-3 py-2 text-sm text-brand"><FolderOpen aria-hidden className="h-4 w-4 shrink-0" /><span className="break-words">{projectName || "このプロジェクト"}</span></p>
                {error && <p className="rounded-lg border border-status-failed/30 bg-status-failed/10 p-4 text-sm text-status-failed" ref={errorRef} role="alert" tabIndex={-1}>{error.message}</p>}
                <fieldset className="min-w-0 space-y-4" disabled={locked}>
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
                  <details ref={linkDetails} className="rounded-lg border border-border-default p-4"><summary className="min-h-12 cursor-pointer py-3 text-sm text-text-secondary">その他（リンク・ラベル）</summary><div className="space-y-3 pt-3">
                    <label className="block space-y-2 text-sm text-text-secondary"><span className="flex items-center gap-2"><Link2 aria-hidden className="h-4 w-4" />リンク</span><input className={`${control} w-full`} name="external_url" onChange={event => setExternalUrl(event.target.value)} placeholder="https://…" type="url" value={externalUrl} /></label>
                    <label className="block space-y-2 text-sm text-text-secondary"><span className="flex items-center gap-2"><Tag aria-hidden className="h-4 w-4" />ラベル</span><input className={`${control} w-full`} disabled={labels.length >= 8} maxLength={24} onBlur={commitLabel} onChange={event => setLabelDraft(event.target.value.replace(",", ""))} onKeyDown={event => { if (event.key === "Enter" || event.key === ",") { event.preventDefault(); commitLabel() } }} placeholder="入力してEnter" value={labelDraft} /></label>
                    {labels.map(label => <button aria-label={`${label} を外す`} className="mr-2 inline-flex min-h-12 items-center gap-2 rounded-lg bg-sidebar-active px-3 text-sm text-text-secondary" key={label} onClick={() => setLabels(items => items.filter(item => item !== label))} type="button">{label}<X aria-hidden className="h-4 w-4" /></button>)}
                  </div></details>
                </fieldset>
              </Drawer.Body>
              {previous && (
                <PreviousTaskNotice
                  save={previous}
                  disabled={locked}
                  editingPrevious={editingPrevious}
                  onChange={setPrevious}
                  onDiscard={discardPrevious}
                  onRetry={retryPrevious}
                />
              )}
              <Drawer.Footer className="shrink-0 border-t border-border-default bg-card p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
                <button
                  aria-busy={saving}
                  data-glass-host=""
                  className="action-primary glass-action w-full"
                  disabled={locked || holdNext || !draftHydrated || !valid || !title.trim()}
                  type="submit"
                >
                  <ActionGlass /><ActionLabel busy={saving} pendingText={resumingSave ? "先ほどのタスクを追加中…" : "追加中…"} icon={<Save aria-hidden className="h-4 w-4" />}>タスクを追加する</ActionLabel>
                </button>
              </Drawer.Footer>
            </form>
          </Drawer.Dialog>
        </Drawer.Content>
      </Drawer.Backdrop>
    </Drawer>
  )
}

function correctedTask({ input, issue }: FailedSave): CreateTaskInput | null {
  if (issue?.field === "link") {
    const url = input.external_url?.trim()
    if (!url) return { ...input, external_url: null }
    if (!URL.canParse(url) || !/^https?:\/\//i.test(url) || !new URL(url).hostname) return null
    return { ...input, external_url: url }
  }
  if (issue?.field === "status") return { ...input, status: undefined, status_option_id: undefined }
  if (issue?.field === "time") return { ...input, time_budget_minutes: SIMPLE_TASK_CREATE.timeBudgetMinutes }
  return input.title.trim() ? input : null
}

function PreviousTaskNotice({ save, disabled, editingPrevious, onChange, onDiscard, onRetry }: {
  save: PreviousSave
  disabled: boolean
  editingPrevious: boolean
  onChange: (save: FailedSave) => void
  onDiscard: () => void
  onRetry: () => void
}) {
  if (!("input" in save)) {
    return <p className="px-4 py-2 text-sm text-text-secondary" role="status">
      {save.state === "queued" ? "先ほどのタスクを送信待ちにしました" : "先ほどのタスクを追加しました"}
    </p>
  }
  const { input, state, issue } = save
  const message = {
    failed: "先ほどのタスクを追加できませんでした",
    retrying: "先ほどのタスクを追加中です",
    retryFailed: "先ほどのタスクの再試行に失敗しました",
  }[state]
  return (
    <div className="mx-4 max-h-[36dvh] shrink-0 space-y-2 overflow-y-auto rounded-lg border border-status-failed/30 bg-status-failed/10 p-3 text-sm [overflow-wrap:anywhere]">
      <p className="text-status-failed" role={state === "retrying" ? "status" : "alert"}>
        {message}
        <span className="block font-semibold text-text-primary">{input.title}</span>
        {issue && <span className="block text-text-primary">{issue.message}</span>}
      </p>
      {(issue?.field === "link" || issue?.field === "title") && (
        <label className="block space-y-1">
          <span>{issue.field === "link" ? "先ほどのタスクのリンク" : "先ほどのタスクのタイトル"}</span>
          <input
            className="min-h-11 w-full rounded-lg border border-border-default bg-card px-3 text-base text-text-primary focus-visible:outline-brand"
            disabled={disabled}
            inputMode={issue.field === "link" ? "url" : "text"}
            name={issue.field === "link" ? "previous_external_url" : "previous_title"}
            onChange={event => onChange({
              ...save, input: { ...input, [issue.field === "link" ? "external_url" : "title"]: event.target.value },
            })}
            value={issue.field === "link" ? input.external_url ?? "" : input.title}
          />
        </label>
      )}
      {editingPrevious && <p>入力中のタスクと同じ内容です。「タスクを追加する」で再試行できます。</p>}
      <div className="flex flex-wrap justify-between gap-2">
        <button aria-label="先ほどのタスクを破棄する" className="action-danger min-h-11" disabled={disabled} onClick={onDiscard} type="button">破棄する</button>
        {!editingPrevious && (
          <button className="action-secondary min-h-11" disabled={disabled || !correctedTask(save)} onClick={onRetry} type="button">
            {state === "retrying" ? "再試行中…" : issue?.field === "status" ? "初期ステータスで再試行する"
              : issue?.field === "time" ? "30分で再試行する" : "再試行する"}
          </button>
        )}
      </div>
      <details>
        <summary className="min-h-11 cursor-pointer py-3 text-text-secondary">送信内容を確認</summary>
        <div className="space-y-1">
          <p>タイトル {input.title}</p>
          {input.source_memo_text && <p className="whitespace-pre-wrap">{input.source_memo_text}</p>}
          {input.scheduled_at && <p>期日 {input.scheduled_at.replace("T", " ")}</p>}
          {input.checklist?.map((item, index) => <p key={index}>・{item}</p>)}
          {input.labels?.length ? <p>ラベル {input.labels.join("、")}</p> : null}
          {input.external_url && <p>{input.external_url}</p>}
        </div>
      </details>
    </div>
  )
}
