"use client"

import { FormEvent, useEffect, useState } from "react"
import Link from "next/link"
import { useRouter, useSearchParams } from "next/navigation"
import { ArrowLeft, CalendarClock, Clock, FileText, FolderKanban, Save } from "lucide-react"
import { fetchProjects } from "@/lib/api/projects"
import { fetchTask, updateTask, type UpdateTaskInput } from "@/lib/api/tasks"
import { taskDescriptionDraft } from "@/lib/tasks/description"
import { useTaskEditGuard } from "@/lib/tasks/use-task-edit-guard"
import type { Project } from "@/types/project"
import type { DelegationType, Task } from "@/types/task"
import { PageLoading } from "@/components/common/PageLoading"
import { useConfirmDialog } from "@/components/common/ConfirmDialogProvider"

const taskTypes: { value: DelegationType; label: string; description: string }[] = [
  { value: "research", label: "リサーチ", description: "調査と比較を任せる" },
  { value: "draft", label: "下書き", description: "文章や構成を作る" },
  { value: "code", label: "コード", description: "実装や修正を進める" },
  { value: "review", label: "レビュー", description: "観点出しと確認を任せる" },
  { value: "other", label: "その他", description: "短い作業や整理を任せる" },
]

function toDateTimeInputValue(iso: string | null | undefined) {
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

function safeTaskReturnPath(value: string | null): string | null {
  if (!value) return null
  try {
    const base = "https://renote.local"
    const url = new URL(value, base)
    const isTaskList = url.pathname === "/tasks"
    const isProject = /^\/projects\/\d+$/.test(url.pathname)
    if (url.origin !== base || (!isTaskList && !isProject)) return null
    return `${url.pathname}${url.search}`
  } catch {
    return null
  }
}

function taskFields(task?: Task) {
  return {
    title: task?.title ?? "",
    source_memo_text: task?.source_memo_text ?? task?.source_memo?.memo_text ?? "",
    description: task ? taskDescriptionDraft(task) : "",
    delegation_type: task?.delegation_type ?? "other",
    time_budget_minutes: task?.time_budget_minutes ?? 30,
    scheduled_at: toDateTimeInputValue(task?.scheduled_at),
    project_id: task?.project_id ?? "",
    objective: task?.objective ?? "",
    expected_output: task?.expected_output ?? "",
    external_url: task?.external_url ?? "",
  }
}

type Fields = ReturnType<typeof taskFields>
type Field = keyof Fields
const labels: Record<Field, string> = {
  title: "タイトル",
  source_memo_text: "依頼メモ",
  description: "詳細",
  delegation_type: "種別",
  time_budget_minutes: "目安",
  scheduled_at: "予定",
  project_id: "プロジェクト",
  objective: "目的",
  expected_output: "期待アウトプット",
  external_url: "外部リンク",
}

function editorFor(task?: Task) {
  const baseline = taskFields(task)
  return { task, baseline, fields: baseline, conflicts: [] as Field[] }
}

type Editor = ReturnType<typeof editorFor>

function changedFields({ fields, baseline }: Editor) {
  return (Object.keys(fields) as Field[]).filter(key => fields[key] !== baseline[key])
}

function refreshEditor(current: Editor, task: Task): Editor {
  const fresh = editorFor(task)
  if (current.task?.id !== task.id) return fresh

  // Compare against the snapshot the user started editing, before replacing it.
  const edited = changedFields(current)
  const overrides = Object.fromEntries(edited.map(key => [key, current.fields[key]]))
  return {
    ...fresh,
    fields: { ...fresh.fields, ...overrides },
    conflicts: edited.filter(key =>
      current.baseline[key] !== fresh.fields[key] && current.fields[key] !== fresh.fields[key]
    ),
  }
}

type EditTaskProps = { initialTask?: Task; taskId: string }

export function EditTaskClient(props: EditTaskProps) {
  return <TaskEditor key={props.taskId} {...props} />
}

function TaskEditor({
  initialTask,
  taskId,
}: EditTaskProps) {
  const router = useRouter()
  const confirm = useConfirmDialog()
  const searchParams = useSearchParams()
  const returnPath = safeTaskReturnPath(searchParams.get("return_to"))
  const [editor, setEditor] = useState(() => editorFor(initialTask))
  const [projects, setProjects] = useState<Project[]>([])
  const [loadState, setLoadState] = useState<"loading" | "failed" | "ready">("loading")
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const { task, fields } = editor
  const {
    title, source_memo_text: sourceMemoText, description, delegation_type: delegationType,
    time_budget_minutes: timeBudgetMinutes, scheduled_at: scheduledAt, project_id: projectId,
    objective, expected_output: expectedOutput, external_url: externalUrl,
  } = fields
  const changed = changedFields(editor)
  const hasChanges = changed.length > 0
  useTaskEditGuard(hasChanges, submitting)

  function change<K extends Field>(key: K, value: Fields[K]) {
    setEditor(current => ({ ...current, fields: { ...current.fields, [key]: value } }))
  }

  useEffect(() => {
    if (loadState !== "loading") return
    let active = true
    fetchTask(taskId)
      .then(data => {
        if (!active) return
        setEditor(current => refreshEditor(current, data))
        setLoadState("ready")
      })
      .catch(() => {
        if (active) setLoadState("failed")
      })
    return () => {
      active = false
    }
  }, [taskId, loadState])

  useEffect(() => {
    let active = true
    fetchProjects()
      .then(data => {
        if (active) setProjects(data)
      })
      .catch(() => {
        if (active) setError("プロジェクトを読み込めませんでした")
      })
    return () => {
      active = false
    }
  }, [taskId])

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!task || task.id !== taskId || loadState !== "ready" || submitting) return

    setSubmitting(true)
    try {
      const conflicts = editor.conflicts.filter(key => changed.includes(key))
      if (conflicts.length) {
        const overwrite = await confirm({
          title: "最新の変更を上書きしますか？",
          description: conflicts.map(key => labels[key]).join("、") + "に別の変更があります。入力した内容で上書きします。",
          confirmLabel: "上書きして保存",
        })
        if (!overwrite) return
      }
      setError(null)
      if (hasChanges) {
        const patch: UpdateTaskInput = Object.fromEntries(changed.map(key => [key, fields[key]]))
        if (patch.description !== undefined) patch.description = description.trim()
        if (patch.external_url !== undefined) patch.external_url = externalUrl.trim() || null
        const saved = await updateTask(task.id, patch)
        setEditor(editorFor(saved))
      }
      router.push(returnPath ?? `/tasks/${task.id}`)
      router.refresh()
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : "委託を更新できませんでした")
    } finally {
      setSubmitting(false)
    }
  }

  if (loadState === "loading" && !task) {
    return <PageLoading label="タスクを読み込み中…" />
  }

  const loadError = loadState === "failed" && (
    <div role="alert" className="rounded-lg border border-status-failed/30 bg-status-failed/10 p-5 text-sm text-status-failed">
      最新のタスクを読み込めませんでした。
      <button type="button" className="min-h-11 px-2 underline" onClick={() => setLoadState("loading")}>
        再読み込み
      </button>
    </div>
  )
  if (!task) return <div className="mx-auto w-full max-w-[960px] px-6 py-8 md:px-8">{loadError}</div>

  const backHref = returnPath ?? `/tasks/${task.id}`
  const backLabel = !returnPath ? "タスク詳細へ戻る"
    : returnPath.startsWith("/tasks") ? "タスク一覧へ戻る" : "プロジェクトへ戻る"

  return (
    <div className="mx-auto w-full max-w-[960px] px-5 py-6 md:px-8">
      <div className="mb-3">
        <Link
          href={backHref}
          replace
          data-task-popup="false"
          data-unsaved-guard-ignore=""
          aria-disabled={submitting}
          className="inline-flex min-h-11 items-center gap-2 text-sm font-medium text-text-secondary transition-colors hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 aria-disabled:opacity-60"
          onNavigate={async event => {
            if (!submitting && !hasChanges) return
            event.preventDefault()
            if (submitting) return
            const discard = await confirm({
              title: "編集を破棄しますか？",
              description: "保存していない変更は失われます。",
              confirmLabel: "破棄して戻る",
            })
            if (discard) router.replace(backHref)
          }}
        >
          <ArrowLeft aria-hidden className="h-4 w-4" />
          {backLabel}
        </Link>
      </div>

      <section className="border-b border-border-default pb-5">
        <p className="flex items-center gap-2 text-[11px] font-semibold text-text-muted">
          <FileText aria-hidden className="h-3.5 w-3.5" />
          EDIT WORK REQUEST
        </p>
        <h1 className="mt-3 text-3xl font-semibold tracking-normal text-text-primary">
          委託を編集
        </h1>
        <p className="mt-2 max-w-2xl text-sm leading-6 text-text-secondary">
          依頼内容・期待する成果・配置先を整えて、AIに渡す作業の前提を更新します。
        </p>
      </section>

      <form className="mt-5 rounded-lg border border-border-default bg-card p-5" onSubmit={handleSubmit}>
        <fieldset disabled={submitting} className="grid min-w-0 gap-5">
          <label className="grid gap-2">
            <span className="text-sm font-semibold text-text-primary">タイトル</span>
            <input
              className="h-11 rounded-md border border-border-default bg-primary px-4 text-sm text-text-primary outline-none transition-colors placeholder:text-text-muted focus:border-brand/60"
              required
              type="text"
              value={title}
              onChange={(event) => change("title", event.target.value)}
            />
          </label>

          <div className="grid gap-4 md:grid-cols-3">
            <label className="grid gap-2">
              <span className="inline-flex items-center gap-2 text-sm font-semibold text-text-primary">
                <FolderKanban aria-hidden className="h-4 w-4 text-text-muted" />
                プロジェクト
              </span>
              <select
                className="h-11 rounded-md border border-border-default bg-primary px-4 text-sm text-text-primary outline-none transition-colors focus:border-brand/60"
                value={projectId}
                onChange={(event) => change("project_id", event.target.value)}
              >
                <option value="">未指定</option>
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
              </select>
            </label>

            <label className="grid gap-2">
              <span className="inline-flex items-center gap-2 text-sm font-semibold text-text-primary">
                <Clock aria-hidden className="h-4 w-4 text-text-muted" />
                目安
              </span>
              <select
                className="h-11 rounded-md border border-border-default bg-primary px-4 text-sm text-text-primary outline-none transition-colors focus:border-brand/60"
                value={timeBudgetMinutes}
                onChange={(event) => change("time_budget_minutes", Number(event.target.value))}
              >
                <option value="15">15 min</option>
                <option value="30">30 min</option>
                <option value="45">45 min</option>
                <option value="60">60 min</option>
                <option value="90">90 min</option>
              </select>
            </label>

            <label className="grid gap-2">
              <span className="inline-flex items-center gap-2 text-sm font-semibold text-text-primary">
                <CalendarClock aria-hidden className="h-4 w-4 text-text-muted" />
                予定
              </span>
              <input
                className="h-11 rounded-md border border-border-default bg-primary px-4 text-sm text-text-primary outline-none transition-colors focus:border-brand/60"
                type="datetime-local"
                value={scheduledAt}
                onChange={(event) => change("scheduled_at", event.target.value)}
              />
            </label>
          </div>

          <label className="grid gap-2">
            <span className="text-sm font-semibold text-text-primary">GitHub / 外部リンク</span>
            <input
              className="h-11 rounded-md border border-border-default bg-primary px-4 text-sm text-text-primary outline-none transition-colors placeholder:text-text-muted focus:border-brand/60"
              type="url"
              inputMode="url"
              placeholder="https://github.com/... （空で解除）"
              value={externalUrl}
              onChange={(event) => change("external_url", event.target.value)}
            />
          </label>

          <div>
            <p className="text-sm font-semibold text-text-primary">種別</p>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              {taskTypes.map((type) => (
                <label
                  className="cursor-pointer rounded-md border border-border-default bg-primary p-4 transition-colors hover:border-brand/40 hover:bg-hover/50"
                  key={type.value}
                >
                  <input
                    checked={delegationType === type.value}
                    className="sr-only peer"
                    name="delegation_type"
                    type="radio"
                    value={type.value}
                    onChange={() => change("delegation_type", type.value)}
                  />
                  <span className="block text-sm font-semibold text-text-primary peer-checked:text-brand">
                    {type.label}
                  </span>
                  <span className="mt-1 block text-xs leading-5 text-text-muted">
                    {type.description}
                  </span>
                </label>
              ))}
            </div>
          </div>

          <label className="grid gap-2">
            <span className="text-sm font-semibold text-text-primary">詳細</span>
            <textarea
              className="min-h-32 resize-none rounded-md border border-border-default bg-primary px-4 py-3 text-sm leading-6 text-text-primary outline-none transition-colors placeholder:text-text-muted focus:border-brand/60"
              placeholder="このタスクの中に残す詳細。プロジェクト全体の記事はドキュメントに書く"
              value={description}
              onChange={(event) => change("description", event.target.value)}
            />
          </label>

          <label className="grid gap-2">
            <span className="text-sm font-semibold text-text-primary">依頼メモ</span>
            <textarea
              className="min-h-32 resize-none rounded-md border border-border-default bg-primary px-4 py-3 text-sm leading-6 text-text-primary outline-none transition-colors placeholder:text-text-muted focus:border-brand/60"
              placeholder="やること・背景・完了条件を書く"
              value={sourceMemoText}
              onChange={(event) => change("source_memo_text", event.target.value)}
            />
          </label>

          <div className="grid gap-4 md:grid-cols-2">
            <label className="grid gap-2">
              <span className="text-sm font-semibold text-text-primary">目的</span>
              <textarea
                className="min-h-28 resize-none rounded-md border border-border-default bg-primary px-4 py-3 text-sm leading-6 text-text-primary outline-none transition-colors placeholder:text-text-muted focus:border-brand/60"
                value={objective}
                onChange={(event) => change("objective", event.target.value)}
              />
            </label>

            <label className="grid gap-2">
              <span className="text-sm font-semibold text-text-primary">期待アウトプット</span>
              <textarea
                className="min-h-28 resize-none rounded-md border border-border-default bg-primary px-4 py-3 text-sm leading-6 text-text-primary outline-none transition-colors placeholder:text-text-muted focus:border-brand/60"
                value={expectedOutput}
                onChange={(event) => change("expected_output", event.target.value)}
              />
            </label>
          </div>
        </fieldset>

        {loadError && <div className="mt-5">{loadError}</div>}
        {error && (
          <p className="mt-5 rounded-md border border-status-failed/30 bg-status-failed/10 px-4 py-3 text-sm text-status-failed">
            {error}
          </p>
        )}

        <div className="mt-6 flex flex-col gap-3 border-t border-border-default pt-5 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-xs leading-5 text-text-muted">
            承認状態や修正回数は、詳細画面の判断操作から更新します。
          </p>
          <button
            className="inline-flex h-10 items-center justify-center gap-2 rounded-md bg-brand px-4 text-sm font-semibold text-brand-foreground transition-colors hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-60"
            disabled={loadState !== "ready" || submitting || title.trim().length === 0}
            type="submit"
          >
            <Save aria-hidden className="h-4 w-4" />
            {submitting ? "保存中..." : loadState === "loading" ? "読み込み中…" : "保存する"}
          </button>
        </div>
      </form>
    </div>
  )
}
