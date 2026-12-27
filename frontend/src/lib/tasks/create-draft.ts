const TASK_DRAFT_EPOCH_KEY = "renote.task.create-draft.epoch"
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

// Only the logout marker is shared across tabs. No identity or task data
// goes into localStorage. An empty marker means no logout has been recorded.
export function taskDraftEpoch(): string | null {
  try {
    return typeof window === "undefined" ? "" : window.localStorage.getItem(TASK_DRAFT_EPOCH_KEY) ?? ""
  } catch {
    return null
  }
}

// Reserve space before persisting a draft. If a later logout cannot
// rotate the marker, deleting it still invalidates every saved copy.
export function ensureTaskDraftEpoch(storage = draftStorage()): string | null {
  const epoch = taskDraftEpoch()
  if (epoch !== "" || typeof window === "undefined") return epoch
  try {
    // Preserve an already owned draft on first use, even if it belongs
    // to another project. Never migrate it across a logout.
    const existing = storage && parseCurrentDraft(storage.getItem(TASK_CREATE_DRAFT_KEY))
    const initial = crypto.randomUUID()
    if (taskDraftEpoch() !== "") return null
    window.localStorage.setItem(TASK_DRAFT_EPOCH_KEY, initial)
    if (existing && storage) storage.setItem(TASK_CREATE_DRAFT_KEY, JSON.stringify({ ...existing, epoch: initial }))
    return initial
  } catch {
    return null
  }
}

export function invalidateTaskCreateDrafts(): void {
  try {
    window.localStorage.setItem(TASK_DRAFT_EPOCH_KEY, crypto.randomUUID())
  } catch {
    try { window.localStorage.removeItem(TASK_DRAFT_EPOCH_KEY) } catch { /* Storage is disabled. */ }
  }
  reconcileTaskCreateDraft(null)
}

type StoredDraft = Partial<TaskCreateDraft> & {
  ownerId?: unknown
  revision?: unknown
  epoch?: unknown
  endAt?: unknown
  objective?: unknown
  expectedOutput?: unknown
}

function parseCurrentDraft(raw: string | null): StoredDraft | null {
  if (!raw) return null
  try {
    const value = JSON.parse(raw) as StoredDraft
    if (typeof value?.ownerId === "string" && value.ownerId && (value.epoch ?? "") === taskDraftEpoch()) {
      return value
    }
  } catch {
    // Invalid or unowned drafts cannot be restored.
  }
  return null
}

export type TaskDraftVersion = { key: string; clear: () => void }

function draftVersion(storage: DraftStorage, raw: string, value: StoredDraft): TaskDraftVersion | undefined {
  if (typeof value.revision !== "string" || !value.revision) return
  return {
    key: JSON.stringify([value.ownerId, value.epoch, value.projectId, value.revision]),
    clear() {
      try {
        if (storage.getItem(TASK_CREATE_DRAFT_KEY) === raw) removeDraft(storage)
      } catch {
        // A completed save must not be retried just because storage is unavailable.
      }
    },
  }
}

export function readTaskCreateDraft(ownerId: string | null, storage = draftStorage()): TaskCreateDraft | null {
  return readTaskDraftSnapshot(ownerId, storage)?.draft ?? null
}

// An empty form has no sessionStorage entry. Retain just its identity in
// this tab while an earlier task may still need a retry or discard.
let emptyForm: { ownerId: string; epoch: string; projectId: string; version: TaskDraftVersion } | undefined

export function clearEmptyTaskDraft(key?: string) {
  if (key && emptyForm?.version.key === key) notifyDraftChanged()
}

export function readTaskDraftSnapshot(ownerId: string | null, storage = draftStorage()) {
  if (!ownerId || !storage) return null
  try {
    const raw = storage.getItem(TASK_CREATE_DRAFT_KEY)
    if (!raw) {
      if (emptyForm?.ownerId !== ownerId || emptyForm.epoch !== taskDraftEpoch()) return null
      return { draft: emptyTaskCreateDraft(emptyForm.projectId), version: emptyForm.version }
    }
    const value = parseCurrentDraft(raw)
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
    if (!isTaskCreateDraftDirty(draft)) return null
    return { draft, version: draftVersion(storage, raw, value) }
  } catch {
    return null
  }
}

function notifyDraftChanged() {
  emptyForm = undefined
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
  expectedEpoch?: string | null,
  retainEmptyVersion = false,
): TaskDraftVersion | undefined {
  if (!ownerId || !storage) return
  const epoch = expectedEpoch === undefined ? ensureTaskDraftEpoch(storage) : expectedEpoch
  if (epoch === null) return
  if (epoch !== taskDraftEpoch()) {
    pruneExpiredTaskCreateDraft(storage)
    return
  }
  try {
    if (!isTaskCreateDraftDirty(draft)) {
      if (readTaskCreateDraft(ownerId, storage)?.projectId === draft.projectId) removeDraft(storage)
      if (!retainEmptyVersion || storage.getItem(TASK_CREATE_DRAFT_KEY)) return
      const key = crypto.randomUUID()
      const version = { key, clear: () => clearEmptyTaskDraft(key) }
      emptyForm = { ownerId, epoch, projectId: draft.projectId, version }
      return version
    }
    const value = { ...draft, ownerId, epoch, revision: crypto.randomUUID() }
    const saved = JSON.stringify(value)
    storage.setItem(TASK_CREATE_DRAFT_KEY, saved)
    notifyDraftChanged()
    return draftVersion(storage, saved, value)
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

// Run before auth is available, including on /login after a redirect.
function pruneExpiredTaskCreateDraft(storage = draftStorage()): boolean {
  if (!storage) return false
  try {
    const raw = storage.getItem(TASK_CREATE_DRAFT_KEY)
    if (parseCurrentDraft(raw)) return true
    if (!raw && emptyForm && emptyForm.epoch === taskDraftEpoch()) return true
    if (raw || emptyForm) removeDraft(storage)
  } catch {
    // Storage access is optional on public pages.
  }
  return false
}

export function watchTaskDraftExpiry(onRecheck?: () => void) {
  let epoch = taskDraftEpoch()
  function check(restored = false) {
    const next = taskDraftEpoch()
    pruneExpiredTaskCreateDraft()
    if (next === epoch && !restored) return
    epoch = next
    onRecheck?.()
  }
  function shown(event: PageTransitionEvent) {
    check(event.persisted)
  }
  function changed(event: StorageEvent) {
    if (event.key === TASK_DRAFT_EPOCH_KEY || event.key === null) check()
  }
  const hasDraft = pruneExpiredTaskCreateDraft()
  window.addEventListener("storage", changed)
  window.addEventListener("pageshow", shown)
  return {
    hasDraft,
    stop() {
      window.removeEventListener("storage", changed)
      window.removeEventListener("pageshow", shown)
    },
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
