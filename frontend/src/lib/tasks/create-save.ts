import { createTask, type CreateTaskInput } from "@/lib/api/tasks"
import { QueuedOfflineError } from "@/lib/pwa/outbox"
import {
  clearEmptyTaskDraft,
  readTaskDraftSnapshot,
  TASK_CREATE_DRAFT_CHANGED_EVENT,
  type TaskDraftVersion,
} from "@/lib/tasks/create-draft"
import type { Task } from "@/types/task"

export type PendingSave = {
  version: TaskDraftVersion
  editedKey?: string
  input: CreateTaskInput
  request: Promise<Task>
}

export type FailedSave = {
  state: "failed" | "retrying" | "retryFailed"
  input: CreateTaskInput
  version: TaskDraftVersion
  issue?: ReturnType<typeof taskInputIssue>
}

export type PreviousSave = FailedSave | { state: "saved" | "queued" }

// Neither an in-flight lock nor a second copy of the task belongs in storage.
const pendingSaves = new Set<PendingSave>()

export function pendingSaveFor(version?: TaskDraftVersion) {
  if (!version) return
  for (const save of pendingSaves) {
    if (save.version.key === version.key || save.editedKey === version.key) return save
  }
}

// The tab has one draft. An unchanged draft only needs a safe error message.
// An edited draft also needs the original input for retrying the earlier task.
export type TaskFormError = { state: "current"; message: string; showLink: boolean }
type DraftFailure = TaskFormError | FailedSave
let failure: { key: string; save: DraftFailure } | undefined

export function forgetFailure() {
  failure = undefined
  window.removeEventListener(TASK_CREATE_DRAFT_CHANGED_EVENT, forgetFailure)
}

export function rememberFailure(key: string, save: DraftFailure) {
  failure = { key, save }
  window.addEventListener(TASK_CREATE_DRAFT_CHANGED_EVENT, forgetFailure, { once: true })
}

export function failureFor(version?: TaskDraftVersion) {
  if (failure && failure.key === version?.key) return failure.save
}

export async function saveTask(input: CreateTaskInput, owner: string, version?: TaskDraftVersion, editedKey?: string) {
  if (failureFor(version)) forgetFailure()
  const request = createTask(input, owner)
  if (!version) return request

  const pending: PendingSave = { version, editedKey, input, request }
  pendingSaves.add(pending)
  function complete() {
    pending.version.clear()
    clearEmptyTaskDraft(pending.editedKey)
  }
  try {
    const task = await request
    complete()
    return task
  } catch (error) {
    if (error instanceof QueuedOfflineError) {
      complete()
    } else {
      const key = pending.editedKey ?? pending.version.key
      if (readTaskDraftSnapshot(owner)?.version?.key === key) {
        rememberFailure(key, key === pending.version.key
          ? taskSaveError(error)
          : { state: "failed", input, version: pending.version, issue: taskInputIssue(error) })
      }
    }
    throw error
  } finally {
    pendingSaves.delete(pending)
  }
}

// Use known field names, never the server's validation text or rejected values.
export function taskInputIssue(error: unknown) {
  if (!error || typeof error !== "object" || !("status" in error) || error.status !== 422) return
  const api = "error" in error ? error.error : null
  if (api && typeof api === "object" && "code" in api) {
    if (api.code === "task_status_invalid" || api.code === "task_status_option_invalid") {
      return { field: "status", message: "ステータスを選び直してください。" } as const
    }
    const details = "details" in api ? api.details : null
    if (api.code === "validation_failed" && details && typeof details === "object") {
      if ("external_url" in details) {
        return { field: "link", message: "リンクは https:// または http:// で始まるURLに直すか、空欄にしてください。" } as const
      }
      if ("title" in details) return { field: "title", message: "タイトルを入力してください。" } as const
      if ("time_budget_minutes" in details) {
        return { field: "time", message: "作業時間が無効です。30分に戻して再試行できます。" } as const
      }
    }
  }
  return { field: "other", message: "入力内容を確認し、必要な項目を修正してください。" } as const
}

// A request can settle either side of hydration. Use the same safe guidance
// for the live form and for a later resume, without retaining the exception.
export function taskSaveError(error: unknown): TaskFormError {
  const issue = taskInputIssue(error)
  return {
    state: "current",
    message: issue ? `タスクを追加できませんでした。${issue.message}` : "作業を保存できませんでした",
    showLink: issue?.field === "link",
  }
}
