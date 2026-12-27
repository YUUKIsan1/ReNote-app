const DEFAULT_TIME_BUDGET_MINUTES = 30
export const TASK_CREATE_DRAFT_KEY = "renote.task.create-draft"
export const TASK_CREATE_DRAFT_CHANGED_EVENT = "renote-task-create-draft-changed"

export type TaskCreateDraftView = "inbox" | "board"

export type TaskCreateDraft = {
  projectId: string
  returnView: TaskCreateDraftView
  title: string
  sourceMemoText: string
  timeBudgetMinutes: number
  statusValue: string
  scheduledAt: string
  labels: string[]
  checklist: string[]
  externalUrl: string
  labelDraft: string
}

type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">

export function emptyTaskCreateDraft(
  projectId = "",
  returnView: TaskCreateDraftView = "inbox",
): TaskCreateDraft {
  return {
    projectId,
    returnView,
    title: "",
    sourceMemoText: "",
    timeBudgetMinutes: DEFAULT_TIME_BUDGET_MINUTES,
    statusValue: "",
    scheduledAt: "",
    labels: [],
    checklist: [],
    externalUrl: "",
    labelDraft: "",
  }
}

export function isTaskCreateDraftDirty(draft: TaskCreateDraft): boolean {
  const blank = emptyTaskCreateDraft(draft.projectId, draft.returnView)
  return (
    draft.title.trim() !== blank.title ||
    draft.sourceMemoText.trim() !== blank.sourceMemoText ||
    draft.timeBudgetMinutes !== blank.timeBudgetMinutes ||
    draft.statusValue !== blank.statusValue ||
    draft.scheduledAt !== blank.scheduledAt ||
    draft.labels.join("\u0000") !== blank.labels.join("\u0000") ||
    draft.checklist.some(item => item.trim()) ||
    draft.externalUrl.trim() !== blank.externalUrl ||
    draft.labelDraft.trim() !== blank.labelDraft
  )
}

export function taskCreateDraftHref(draft: TaskCreateDraft): string {
  if (draft.projectId) return `/projects/${draft.projectId}/new?view=${draft.returnView}`
  const params = new URLSearchParams()
  if (draft.returnView !== "inbox") params.set("view", draft.returnView)
  const query = params.toString()
  return query ? `/tasks/new?${query}` : "/tasks/new"
}

export function isTaskCreateDraftPage(pathname: string, draft: TaskCreateDraft | null): boolean {
  if (!draft) return false
  if (draft.projectId) return pathname === `/projects/${draft.projectId}/new`
  return pathname === "/tasks/new"
}

function parseDraftView(value: unknown): TaskCreateDraftView {
  if (value === "board") return value
  return "inbox"
}

function draftStorage(): DraftStorage | null {
  try {
    return window.sessionStorage
  } catch {
    return null
  }
}

export function readTaskCreateDraft(ownerId: string | null, storage = draftStorage()): TaskCreateDraft | null {
  if (!ownerId || !storage) return null
  try {
    const raw = storage.getItem(TASK_CREATE_DRAFT_KEY)
    if (!raw) return null
    const value = JSON.parse(raw) as Partial<TaskCreateDraft> & {
      ownerId?: unknown
      endAt?: unknown
      objective?: unknown
      expectedOutput?: unknown
    }
    if (value?.ownerId !== ownerId) return null
    const draft: TaskCreateDraft = {
      ...emptyTaskCreateDraft(
        typeof value.projectId === "string" ? value.projectId : "",
        parseDraftView(value.returnView),
      ),
      title: typeof value.title === "string" ? value.title : "",
      sourceMemoText: [
        typeof value.sourceMemoText === "string" ? value.sourceMemoText : "",
        typeof value.objective === "string" && value.objective.trim()
          ? `目的: ${value.objective.trim()}`
          : "",
        typeof value.expectedOutput === "string" && value.expectedOutput.trim()
          ? `期待する結果: ${value.expectedOutput.trim()}`
          : "",
        typeof value.endAt === "string" && value.endAt.trim()
          ? `終了予定: ${value.endAt.trim()}`
          : "",
      ]
        .filter((part) => part.trim())
        .join("\n\n"),
      timeBudgetMinutes:
        typeof value.timeBudgetMinutes === "number" && Number.isFinite(value.timeBudgetMinutes)
          ? value.timeBudgetMinutes
          : DEFAULT_TIME_BUDGET_MINUTES,
      statusValue: typeof value.statusValue === "string" ? value.statusValue : "",
      scheduledAt: typeof value.scheduledAt === "string" ? value.scheduledAt : "",
      labels: Array.isArray(value.labels)
        ? value.labels.filter((label): label is string => typeof label === "string")
        : [],
      checklist: Array.isArray(value.checklist) ? value.checklist.filter((item): item is string => typeof item === "string").slice(0, 20).map(item => item.slice(0, 120)) : [],
      externalUrl: typeof value.externalUrl === "string" ? value.externalUrl : "",
      labelDraft: typeof value.labelDraft === "string" ? value.labelDraft : "",
    }
    return isTaskCreateDraftDirty(draft) ? draft : null
  } catch {
    return null
  }
}

function notifyDraftChanged() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(TASK_CREATE_DRAFT_CHANGED_EVENT))
  }
}

// The completion callback belongs to this exact write. A late save can
// finish after navigation, even after a new draft with identical text.
export function writeTaskCreateDraft(
  draft: TaskCreateDraft,
  ownerId: string | null,
  storage = draftStorage(),
): (() => void) | undefined {
  if (!ownerId || !storage) return
  try {
    if (!isTaskCreateDraftDirty(draft)) {
      if (readTaskCreateDraft(ownerId, storage)?.projectId === draft.projectId) removeDraft(storage)
      return
    }
    const saved = JSON.stringify({ ...draft, ownerId, revision: crypto.randomUUID() })
    storage.setItem(TASK_CREATE_DRAFT_KEY, saved)
    notifyDraftChanged()
    return () => {
      try {
        if (storage.getItem(TASK_CREATE_DRAFT_KEY) === saved) removeDraft(storage)
      } catch {
        // A completed save must not be retried just because storage is unavailable.
      }
    }
  } catch {
    // Keep the in-progress form even if sessionStorage is unavailable.
  }
}

function removeDraft(storage: DraftStorage): void {
  try {
    storage.removeItem(TASK_CREATE_DRAFT_KEY)
  } catch {
    // Storage restrictions must not block sign-out.
  }
  notifyDraftChanged()
}

export function clearTaskCreateDraft(ownerId: string | null, storage = draftStorage()): void {
  if (storage && readTaskCreateDraft(ownerId, storage)) removeDraft(storage)
}

export function hasTaskCreateDraft(): boolean {
  try {
    return Boolean(draftStorage()?.getItem(TASK_CREATE_DRAFT_KEY))
  } catch {
    return false
  }
}

// Only run on a confirmed account or explicit sign-out. Never adopt an
// unowned draft from a previous version, even for the same project.
export function reconcileTaskCreateDraft(ownerId: string | null, storage = draftStorage()): void {
  if (storage && !readTaskCreateDraft(ownerId, storage)) removeDraft(storage)
}

export function shouldShowTaskCreateDock(pathname: string, draft: TaskCreateDraft | null): boolean {
  return Boolean(draft && isTaskCreateDraftDirty(draft) && !isTaskCreateDraftPage(pathname, draft))
}
