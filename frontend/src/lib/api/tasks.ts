import { serializeTaskScheduledAt } from "@/lib/tasks/scheduled-at"
import { PROJECTS_CHANGED_EVENT } from "@/lib/projects/events"
import { apiFetch, apiFetchForOwner, ApiException, readFreshBrowserSessionUserId, readPersistedBrowserSessionUserId } from "@/lib/api/client"
import { createWithOfflineQueue } from "@/lib/pwa/outbox-sync"
import type { DocumentDetail, DocumentType } from "@/types/document"
import { queuePatch } from "@/lib/pwa/offline-views"
import { QueuedOfflineError } from "@/lib/pwa/outbox"
import type { DelegationType, ProjectStatusOption, Task, TaskFilters, TaskSection, TaskStatus } from "@/types/task"

export const PREVIEW_TASK_LIMIT = 50

function taskQuery(filters: TaskFilters = {}) {
  const params = new URLSearchParams()

  if (filters.today) params.set("today", "true")
  if (filters.status) params.set("status", filters.status)
  if (filters.project_id) params.set("project_id", filters.project_id)
  if (filters.delegation_type) params.set("delegation_type", filters.delegation_type)
  if (filters.q?.trim()) params.set("q", filters.q.trim())
  if (filters.limit) params.set("limit", String(filters.limit))
  if (filters.incomplete) params.set("incomplete", "true")
  if (filters.preview) params.set("preview", filters.preview)
  if (filters.preview_period) params.set("preview_period", filters.preview_period)
  filters.preview_sources?.forEach((source) => params.append("preview_sources[]", source))
  filters.selected_task_ids?.forEach((id) => params.append("selected_task_ids[]", id))

  const query = params.toString()
  return query ? `?${query}` : ""
}

let tasksRequest: Promise<Task[]> | null = null
let cachedTasks: Task[] | null = null
let cachedTasksAt = 0
let taskListGeneration = 0
const TASK_LIST_CACHE_MS = 30_000

function invalidateTaskListCache() {
  cachedTasks = null
  cachedTasksAt = 0
  taskListGeneration += 1
  tasksRequest = null
}

export const TASKS_CHANGED_EVENT = "renote-tasks-changed"

function notifyTasksChanged() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(TASKS_CHANGED_EVENT))
  }
}

/** Project deletion also detaches Tasks without a Task mutation endpoint. */
export function invalidateTaskList() {
  invalidateTaskListCache()
  notifyTasksChanged()
}

async function mutateTask<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } finally {
    invalidateTaskListCache()
    notifyTasksChanged()
  }
}

export async function fetchTasks(filters: TaskFilters = {}): Promise<Task[]> {
  const query = taskQuery(filters)
  if (query || typeof indexedDB !== "undefined") {
    const data = await apiFetch<{ tasks: Task[] }>(`/api/v1/tasks${query}`, {
      cache: "no-store",
    })
    return data.tasks
  }

  if (cachedTasks && Date.now() - cachedTasksAt < TASK_LIST_CACHE_MS) {
    return cachedTasks
  }

  if (!tasksRequest) {
    const generation = taskListGeneration
    tasksRequest = apiFetch<{ tasks: Task[] }>("/api/v1/tasks", {
      cache: "no-store",
    })
      .then((data) => {
        if (generation === taskListGeneration) {
          cachedTasks = data.tasks
          cachedTasksAt = Date.now()
        }
        return data.tasks
      })
      .finally(() => {
        if (generation === taskListGeneration) {
          tasksRequest = null
        }
      })
  }

  return tasksRequest
}

export async function fetchTask(id: string, expectedUserId?: string): Promise<Task> {
  const path = `/api/v1/tasks/${encodeURIComponent(id)}`
  const data = expectedUserId === undefined
    ? await apiFetch<{ task: Task }>(path, { cache: "no-store" })
    : await apiFetchForOwner<{ task: Task }>(path, expectedUserId, { cache: "no-store" })
  return data.task
}

export interface CreateTaskInput {
  status?: TaskStatus
  status_option_id?: string
  title: string
  source_memo_text: string
  delegation_type: DelegationType
  time_budget_minutes: number
  scheduled_at?: string
  project_id?: string
  description?: string
  objective?: string
  expected_output?: string
  labels?: string[]
  checklist?: string[]
  external_url?: string | null
}

export type UpdateTaskInput = Partial<Omit<CreateTaskInput, "status" | "status_option_id">> & {
  expected_project_id?: never
}

// The project precondition selects the deadline-only PATCH contract.
type TimelineDeadlineInput = { expected_project_id: string; scheduled_at: string }
type TimelineDeadline = Pick<Task, "id" | "scheduled_at"> & { project_id: string }

function taskWritePayload<T extends { scheduled_at?: string }>(input: T) {
  return input.scheduled_at === undefined ? input : { ...input, scheduled_at: serializeTaskScheduledAt(input.scheduled_at) }
}

export async function createTask(input: CreateTaskInput, expectedOwnerId?: string): Promise<Task> {
  const checkOwner = async (read: () => Promise<string | null>) => {
    const owner = await read()
    if (owner !== expectedOwnerId) throw new ApiException(0, { code: "session_mismatch", message: "アカウントが変わりました。タスクを開き直してください。" })
    return owner
  }
  const body = JSON.stringify({ task: taskWritePayload(input) })
  return mutateTask(async () => {
    const data = await createWithOfflineQueue(
      { method: "POST", path: "/api/v1/tasks", body },
      (idempotencyKey, expectedUserId) =>
        expectedUserId
          ? apiFetchForOwner<{ task: Task }>("/api/v1/tasks", expectedUserId, {
              method: "POST",
              body,
              headers: { "Idempotency-Key": idempotencyKey },
            })
          : apiFetch<{ task: Task }>("/api/v1/tasks", {
              method: "POST",
              body,
              headers: { "Idempotency-Key": idempotencyKey },
            }),
      expectedOwnerId === undefined ? undefined : {
        readUserId: () => checkOwner(readFreshBrowserSessionUserId),
        readOfflineUserId: () => checkOwner(readPersistedBrowserSessionUserId),
      },
    )
    return data.task
  })
}

export function updateTask(id: string, input: TimelineDeadlineInput, owner: string): Promise<TimelineDeadline>
export function updateTask(id: string, input: UpdateTaskInput): Promise<Task>
export async function updateTask(id: string, input: UpdateTaskInput | TimelineDeadlineInput, owner?: string): Promise<Task | TimelineDeadline> {
  return mutateTask(async () => {
    const path = `/api/v1/tasks/${id}`
    const body = JSON.stringify({ task: taskWritePayload(input) })
    const data = owner
      ? await apiFetchForOwner<{ task: TimelineDeadline }>(path, owner, { method: "PATCH", body })
      : await apiFetch<{ task: Task }>(path, { method: "PATCH", body })
    return data.task
  })
}

export async function deleteTask(id: string): Promise<void> {
  return mutateTask(async () => {
    await apiFetch<void>(`/api/v1/tasks/${id}`, { method: "DELETE" })
  })
}

export async function approveTask(id: string): Promise<Task> {
  return mutateTask(async () => {
    const data = await apiFetch<{ task: Task }>(`/api/v1/tasks/${id}/approve`, { method: "POST" })
    return data.task
  })
}

export async function partialApproveTask(
  id: string,
  sections: TaskSection[],
): Promise<Task> {
  return mutateTask(async () => {
    const data = await apiFetch<{ task: Task }>(`/api/v1/tasks/${id}/partial_approve`, {
      method: "POST",
      body: JSON.stringify({ sections }),
    })
    return data.task
  })
}

export async function reviseTask(id: string, revisionNote: string): Promise<Task> {
  return mutateTask(async () => {
    const data = await apiFetch<{ task: Task }>(`/api/v1/tasks/${id}/revise`, {
      method: "POST",
      body: JSON.stringify({ revision_note: revisionNote }),
    })
    return data.task
  })
}

export async function transitionTask(id: string, status: TaskStatus, statusOptionId?: string,
  scheduledAt?: string | null, previous?: Task, option?: ProjectStatusOption): Promise<Task> {
  return mutateTask(async () => {
    const path = `/api/v1/tasks/${id}/transition`
    const body = JSON.stringify({ status, status_option_id: statusOptionId, scheduled_at: scheduledAt })
    const send = (_key: string, owner: string | null) => owner
      ? apiFetchForOwner<{ task: Task }>(path, owner, { method: "PATCH", body })
      : apiFetch<{ task: Task }>(path, { method: "PATCH", body })
    try {
      const data = await createWithOfflineQueue({ method: "PATCH", body, path: path }, send, {
        enqueue: (owner, item) => queuePatch(owner, item, previous),
      })
      return data.task
    } catch (error) {
      if (!(error instanceof QueuedOfflineError) || !previous) throw error
      return { ...previous, status, status_option: option ?? null, offline_pending: true,
        scheduled_at: scheduledAt === undefined ? previous.scheduled_at : scheduledAt }
    }
  })
}

export interface CreateTaskDocumentInput {
  title: string
  document_type: DocumentType
  excerpt?: string
}

export async function createTaskDocument(
  id: string,
  input: CreateTaskDocumentInput,
): Promise<{ document: DocumentDetail; task: Task }> {
  const result = await mutateTask(async () => {
    const data = await apiFetch<{ document: DocumentDetail; task: Task }>(
      `/api/v1/tasks/${id}/create_document`,
      {
        method: "POST",
        body: JSON.stringify({ document: input }),
      },
    )
    return data
  })
  if (typeof window !== "undefined") window.dispatchEvent(new Event(PROJECTS_CHANGED_EVENT))
  return result
}
