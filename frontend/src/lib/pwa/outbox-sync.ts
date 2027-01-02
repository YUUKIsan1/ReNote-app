"use client"

import {
  apiFetchForOwner,
  ApiException,
  readFreshBrowserSessionUserId,
  readPersistedBrowserSessionUserId,
  isSessionMismatchError,
} from "@/lib/api/client"
import {
  enqueueOutbox,
  listOutbox,
  markOutboxFailed,
  removeOutbox,
  sendOrQueue,
  isQueueableSendFailure,
  QueuedOfflineError,
} from "./outbox"
import { withOutboxLock } from "./outbox-lock"
import { flushOutbox, type OutboxEntry, type FlushStore, type FlushSend } from "./outbox-flush"

import { matchView } from "./offline-views"
import { latestVersion, replay, type Latest } from "./replay"

// Bypass snapshots for comparisons, including when the connection drops mid-request.
function readLatest(path: string, owner: string) {
  return apiFetchForOwner<Latest>(path, owner, { cache: "no-store" }, true)
}

export function loadConflict(item: Parameters<typeof latestVersion>[0]) {
  return latestVersion(item, readLatest)
}

export const OUTBOX_FLUSHED_EVENT = "renote-outbox-flushed"
/** 送信待ちの件数や「送信中」が変わったときに出す。detail は持たない（受け手が読み直す）。 */
export const OUTBOX_CHANGED_EVENT = "renote-outbox-changed"

let sendingOutboxId: number | null = null

// A sent row is removed before the batch's refresh event. Keep just its
// owner and task ID until then, so the timeline cannot edit a stale deadline.
let activeFlush: { owner: string; deadlineTaskIds: Set<string> } | null = null

function deadlineTaskId(item: OutboxEntry) {
  if (item.method !== "PATCH") return null
  const target = matchView(item.path)
  if (target?.kind !== "tasks" || target.action !== "transition" || !target.id) return null
  try {
    // An explicit null clears the deadline. Status-only transitions omit it.
    return Object.hasOwn(JSON.parse(item.body), "scheduled_at") ? target.id : null
  } catch {
    // A damaged transition must not unblock an edit or break the drain.
    return target.id
  }
}

export async function hasPendingTaskDeadline(owner: string, taskId: string) {
  const items = typeof indexedDB === "undefined" ? [] : await listOutbox(owner)
  return (activeFlush?.owner === owner && activeFlush.deadlineTaskIds.has(taskId))
    || items.some(item => deadlineTaskId(item) === taskId)
}

export const TASK_DEADLINE_SYNCED_KEY = "renote:task-deadline-synced"

// Other tabs share the outbox but do not receive this window's flush event.
// Send only a marker, never task or user data.
function notifyOtherTabs(key: string) {
  try {
    window.localStorage.setItem(key, "1")
    window.localStorage.removeItem(key)
  } catch {
    // Disabled storage must not cause a successful PATCH to be replayed.
  }
}

/** いま送っている outbox の id（なければ null）。一覧の「送信中」表示に使う。 */
export function getSendingOutboxId(): number | null {
  return sendingOutboxId
}

export function notifyOutboxChanged() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(OUTBOX_CHANGED_EVENT))
}

async function registerBackgroundSync() {
  try {
    const registration = await navigator.serviceWorker?.getRegistration("/")
    const sync = (registration as ServiceWorkerRegistration & { sync?: { register(tag: string): Promise<void> } } | undefined)?.sync
    if (sync) await sync.register("renote-outbox")
  } catch {
    // Background Sync is Chromium-only; online/visibilitychange covers the rest.
  }
}

let flushAborted = false

// Sign-out (or an explicit caller) stops an in-flight drain before the outbox
// is wiped, so a queued body can never be sent under a different session.
export function abortOutboxFlush() {
  flushAborted = true
}

export type CreateWithOfflineQueueDeps = {
  readUserId?: () => Promise<string | null>
  readOfflineUserId?: () => Promise<string | null>
  enqueue?: (
    userId: string,
    item: { method: string; path: string; body: string; idempotencyKey: string },
  ) => Promise<void>
}

/**
 * Runs `send` (an apiFetch call) with a fresh Idempotency-Key. The outbox
 * owner is resolved BEFORE the first send, bound to the session the request's
 * bearer comes from. On a network failure the request is queued under that
 * owner — with the same key, so a retry after a lost response can never
 * double-create — and a QueuedOfflineError is thrown so the caller can show
 * "保存に回しました" instead of an error. HTTP-level failures (auth,
 * validation, 5xx) are rethrown untouched, and a sign-out aborting the flush
 * also blocks the save.
 */
export async function createWithOfflineQueue<T>(
  item: { method: string; path: string; body: string },
  send: (idempotencyKey: string, expectedUserId: string | null) => Promise<T>,
  deps: CreateWithOfflineQueueDeps = {},
): Promise<T> {
  try {
    return await sendOrQueue(item, send, {
      readUserId: deps.readUserId ?? readFreshBrowserSessionUserId,
      readOfflineUserId: deps.readOfflineUserId ?? readPersistedBrowserSessionUserId,
      isOffline: () => typeof navigator !== "undefined" && navigator.onLine === false,
      enqueue: deps.enqueue ?? enqueueOutbox,
      aborted: () => flushAborted,
      // A session mismatch means the request never went out — keep the draft
      // under the composer rather than erroring or sending under the new account.
      queueable: (error) => isQueueableSendFailure(error) || isSessionMismatchError(error),
    })
  } catch (error) {
    if (error instanceof QueuedOfflineError) {
      notifyOutboxChanged()
      void registerBackgroundSync()
    }
    throw error
  }
}

export type FlushUserOutboxDeps = {
  readUserId?: () => Promise<string | null>
  store?: FlushStore
  send?: FlushSend
}

/**
 * Drains the signed-in user's outbox. Safe to call on every online/visibility
 * signal; concurrent calls collapse. Each item is checked against the current
 * session's user id right before it is sent — an account switch, sign-out, or
 * an aborted flush stops the drain with the remaining items kept. Dispatches
 * OUTBOX_FLUSHED_EVENT with {sent, failed, remaining}; failed items stay in
 * the outbox for the UI to surface.
 */
export async function flushUserOutbox(deps: FlushUserOutboxDeps = {}): Promise<void> {
  if (activeFlush) return
  const readUserId = deps.readUserId ?? readFreshBrowserSessionUserId
  const userId = await readUserId()
  if (!userId || activeFlush || flushAborted) return
  const deadlineTaskIds = new Set<string>()
  activeFlush = { owner: userId, deadlineTaskIds }
  try {
    const store: FlushStore = deps.store ?? {
      list: () => listOutbox(userId),
      remove: removeOutbox,
      markFailed: markOutboxFailed,
    }
    const baseSend: FlushSend = deps.send ?? (async (item) => {
      try {
        // Owner-verified send: one fresh session read both checks the subject
        // matches the queue owner and supplies the bearer — a cache-expiry or
        // account-switch boundary can never send A's body as B.
        if (!item.userId) return { ok: false as const, retryable: false, error: "missing_owner" }
        const owner = item.userId
        return await replay(item, readLatest, async () => {
          if (flushAborted) throw new Error("aborted")
          await apiFetchForOwner(item.path, owner, {
            method: item.method,
            body: item.body,
            headers: { "Idempotency-Key": item.idempotencyKey },
          })
        })
      } catch (error) {
        if (error instanceof ApiException) {
          // Network loss, expired token, and server-side failures keep the
          // item and stop the drain; only definitive 4xx marks it failed.
          const retryable =
            error.status === 0 ||
            error.status === 401 ||
            error.status === 408 ||
            error.status === 429 ||
            error.status >= 500
          return { ok: false as const, retryable, error: error.error.code }
        }
        return { ok: false as const, retryable: true }
      }
    })
    const send: FlushSend = async (item) => {
      const taskId = deadlineTaskId(item)
      if (taskId) deadlineTaskIds.add(taskId)
      sendingOutboxId = item.id
      notifyOutboxChanged()
      try {
        const result = await baseSend(item)
        // Invalidate stale editors before removing the deadline guard.
        if (result.ok && taskId) notifyOtherTabs(TASK_DEADLINE_SYNCED_KEY)
        return result
      } finally {
        sendingOutboxId = null
      }
    }
    await withOutboxLock(async () => {
      // A waiting tab may have changed accounts or signed out. Read the
      // shared queue only after acquiring the lock, never from a prior snapshot.
      const stillOwner = async () => {
        if (flushAborted) return false
        const current = await readUserId()
        return !flushAborted && current === userId
      }
      if (!(await stillOwner())) return
      const result = await flushOutbox(store, send, async item => item.userId === userId && stillOwner())
      if (result.sent > 0 || result.failed > 0) {
        // Other tabs can now read the committed queue, including failed retries.
        notifyOtherTabs(OUTBOX_FLUSHED_EVENT)
        window.dispatchEvent(new CustomEvent(OUTBOX_FLUSHED_EVENT, { detail: result }))
      }
    })
  } finally {
    activeFlush = null
    sendingOutboxId = null
    notifyOutboxChanged()
  }
}
