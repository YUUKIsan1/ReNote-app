import { SHARE_TTL } from "./handoff.ts"
import { readShareTarget } from "./share-target.ts"
import { discardShare, pendingShare, scheduleShareExpiry } from "./storage.ts"

export type SaveKind = "memo" | "task"
type Save = { kind: SaveKind }
type Editor = {
  id: string
  owner: string
  expires: number | null
  draft: ReturnType<typeof readShareTarget>
  memoText: string
  taskTitle: string
  saving: { attempt: Save; sent: boolean } | null
  result: { kind: SaveKind; queued: boolean } | null
  error: string | null
}

// One active handoff per tab, independent of AppShell's keyed subtree. Only
// openEditor (after browser auth) creates state. Edits never enter storage.
let current: Editor | null = null
let stopExpiry: (() => void) | undefined
const listeners = new Set<() => void>()
const expired = "共有内容の有効期限が切れました。もう一度共有してください。"

export function subscribeEditor(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function getEditor() { return current }

function publish(next: Editor | null) {
  if (current?.expires !== next?.expires || current?.id !== next?.id) {
    stopExpiry?.()
    stopExpiry = next?.expires ? scheduleShareExpiry(next.expires, expireEditor) : undefined
  }
  current = next
  listeners.forEach(listener => listener())
}

function fields(body = "") {
  const draft = readShareTarget(new URLSearchParams(body))
  return { draft, memoText: draft.memoText, taskTitle: draft.taskTitle }
}

export function reconcileEditor(owner: string | null) {
  if (!current || current.owner === owner) return
  discardShare(current.id)
  publish(null)
}

export function openEditor(owner: string) {
  reconcileEditor(owner)
  expireEditor()
  const pending = pendingShare(owner)
  if (current && (!pending || pending.id === current.id)) return
  publish({
    owner, id: pending?.id ?? crypto.randomUUID(), expires: pending?.expires ?? null,
    ...fields(pending?.body), saving: null, result: null, error: null,
  })
}

export function editShare(entry: Editor, patch: { memoText: string } | { taskTitle: string }) {
  if (entry !== current || entry.saving || entry.result) return
  publish({ ...entry, ...patch, expires: entry.expires ?? Date.now() + SHARE_TTL })
}

export function cancelShare(entry: Editor) {
  if (entry !== current || entry.saving) return
  discardShare(entry.id)
  publish({ ...entry, ...fields(), expires: null, result: null, error: null })
}

export function expireEditor() {
  if (!current?.expires || Date.now() < current.expires) return
  discardShare(current.id)
  // Erase the source on time. A request already handed to the API still
  // owns its slot until it settles; a pending owner check must never send.
  const saving = current.saving?.sent ? current.saving : null
  publish({ ...current, ...fields(), expires: null, saving, error: saving ? null : expired })
}

export function beginSave(entry: Editor, kind: SaveKind) {
  expireEditor()
  if (current !== entry || entry.saving || entry.result) return null
  const attempt = { kind }
  publish({ ...entry, saving: { attempt, sent: false }, error: null })
  return attempt
}

export function dispatchSave(save: Save) {
  expireEditor()
  if (current?.saving?.attempt !== save) return false
  publish({ ...current, saving: { attempt: save, sent: true } })
  return true
}

export function finishSave(save: Save, queued: boolean) {
  if (current?.saving?.attempt !== save) return
  discardShare(current.id)
  publish({ ...current, ...fields(), expires: null, saving: null, result: { kind: save.kind, queued }, error: null })
}

export function stopSave(save: Save, failed = false) {
  expireEditor()
  if (current?.saving?.attempt !== save) return
  const error = !current.expires ? expired : failed
    ? "保存できませんでした。入力を残しています。接続を確認して、もう一度お試しください。"
    : null
  publish({ ...current, saving: null, error })
}
