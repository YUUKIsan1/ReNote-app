export type OutboxItem = {
  id: number
  userId: string
  method: string
  path: string
  body: string
  idempotencyKey: string
  createdAt: number
  failedAt?: number
  lastError?: string
  previousStatus?: string
  previousOption?: string | null
  conflict?: boolean
}

export class QueuedOfflineError extends Error {
  constructor() {
    super("オフラインのため保存に回しました。オンライン復帰時に送信します")
    this.name = "QueuedOfflineError"
  }
}

const NETWORK_ERROR_PATTERN =
  /load failed|failed to fetch|networkerror|network request failed|fetch failed|aborted|econnrefused|enotfound|timed out|timeout/i

export function isOfflineFailure(error: unknown): boolean {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true
  return error instanceof Error && NETWORK_ERROR_PATTERN.test(error.message)
}

// A send failure worth retrying later: the transport never got an answer
// (apiFetch maps that to status 0 / network_error) or a raw fetch-like error.
// HTTP responses — auth, validation, even 5xx — came back from the server, so
// they are deliberately not queueable here.
export function isQueueableSendFailure(error: unknown): boolean {
  const status = (error as { status?: unknown } | null | undefined)?.status
  if (typeof status === "number") {
    const code = (error as { error?: { code?: unknown } }).error?.code
    return status === 0 && code === "network_error"
  }
  return isOfflineFailure(error)
}

const DB_NAME = "renote-outbox"
const STORE = "outbox"
const SNAPSHOT_STORE = "snapshots"
const VERSION = 2

export function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: "id", autoIncrement: true })
        store.createIndex("by_user", "userId", { unique: false })
      }
      if (!db.objectStoreNames.contains(SNAPSHOT_STORE)) {
        const store = db.createObjectStore(SNAPSHOT_STORE, { keyPath: "key" })
        store.createIndex("by_user", "userId", { unique: false })
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

// Resolve only when the transaction commits — request.onsuccess alone fires
// before the write is durable, and callers clear the user's input on success.
function tx<T>(db: IDBDatabase, mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return txStore(db, STORE, mode, run)
}

function txStore<T>(
  db: IDBDatabase,
  storeName: string,
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, mode)
    let result: T | undefined
    const request = run(transaction.objectStore(storeName))
    request.onsuccess = () => {
      result = request.result
    }
    transaction.oncomplete = () => resolve(result as T)
    transaction.onerror = () => reject(transaction.error)
    transaction.onabort = () => reject(transaction.error)
  })
}

// Mutations that need read-modify-write (get → put) inside one transaction.
function txMutate(db: IDBDatabase, mutate: (store: IDBObjectStore) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE, "readwrite")
    mutate(transaction.objectStore(STORE))
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error)
    transaction.onabort = () => reject(transaction.error)
  })
}

// The queue intentionally stores no tokens — a fresh access token is read at
// send time, so a stale or signed-out token can never be replayed.
export async function enqueueOutbox(
  userId: string,
  item: { method: string; path: string; body: string; idempotencyKey: string },
): Promise<void> {
  const db = await openDb()
  try {
    await tx(db, "readwrite", (store) =>
      store.add({
        userId,
        method: item.method,
        path: item.path,
        body: item.body,
        idempotencyKey: item.idempotencyKey,
        createdAt: Date.now(),
      } satisfies Omit<OutboxItem, "id">),
    )
  } finally {
    db.close()
  }
}

export async function listOutbox(userId: string): Promise<OutboxItem[]> {
  const db = await openDb()
  try {
    return await tx(db, "readonly", (store) => store.index("by_user").getAll(userId))
  } finally {
    db.close()
  }
}

export async function listFailedOutbox(userId: string): Promise<OutboxItem[]> {
  return (await listOutbox(userId)).filter((item) => item.failedAt != null)
}

// A definitive send failure (4xx) keeps the item so the user can copy and
// re-enter the content; it is skipped by later flushes until cleared.
export async function markOutboxFailed(id: number, error: string, key?: string): Promise<void> {
  const db = await openDb()
  try {
    await txMutate(db, (store) => {
      const get = store.get(id)
      get.onsuccess = () => {
        if (get.result && (!key || get.result.idempotencyKey === key)) {
          store.put({ ...get.result, failedAt: Date.now(), lastError: error, conflict: error === "conflict" })
        }
      }
    })
  } finally {
    db.close()
  }
}

// A stale failure drawer must not delete a retry in another tab. Retrying
// preserves the idempotency key, so check the failure in the write transaction.
export async function updateFailedOutbox(item: OutboxItem, action: "retry" | "discard"): Promise<boolean> {
  const db = await openDb()
  let changed = false
  try {
    await txMutate(db, store => {
      const get = store.get(item.id)
      get.onsuccess = () => {
        const current: OutboxItem | undefined = get.result
        if (!current || current.userId !== item.userId || current.idempotencyKey !== item.idempotencyKey ||
            current.failedAt == null || current.failedAt !== item.failedAt || current.conflict !== item.conflict) return
        if (action === "discard") {
          store.delete(current.id)
        } else {
          // Conflicts require an explicit rebase against the latest version.
          if (current.conflict) return
          delete current.failedAt
          delete current.lastError
          store.put(current)
        }
        changed = true
      }
    })
    return changed
  } finally {
    db.close()
  }
}

export type SendOrQueueDeps = {
  readUserId: () => Promise<string | null>
  // Fast owner read for the clearly-offline path (e.g. persisted storage).
  // An offline token refresh inside auth.getSession() can stall on retries,
  // so the offline branch never calls readUserId's full session check.
  readOfflineUserId?: () => Promise<string | null>
  // When true, the send is skipped and the request is filed immediately.
  isOffline?: () => boolean
  enqueue: (
    userId: string,
    item: { method: string; path: string; body: string; idempotencyKey: string },
  ) => Promise<void>
  aborted?: () => boolean
  queueable?: (error: unknown) => boolean
}

// Sends `send` with a fresh Idempotency-Key. The owner resolved BEFORE the
// send is handed to the send itself, so the wrapper can refuse to build a
// bearer under any other subject; on a queueable failure the request is
// stored under that pinned owner and an in-flight account switch can never
// re-file one user's body under another user's queue.
export async function sendOrQueue<T>(
  item: { method: string; path: string; body: string },
  send: (idempotencyKey: string, expectedUserId: string | null) => Promise<T>,
  deps: SendOrQueueDeps,
): Promise<T> {
  const idempotencyKey = crypto.randomUUID()
  // Clearly offline (navigator.onLine === false): skip the send attempt — it
  // can only stall on session refresh and a doomed fetch — and file the
  // draft under the persisted owner immediately.
  if (deps.isOffline?.()) {
    const offlineOwnerUserId = await (deps.readOfflineUserId ?? deps.readUserId)()
    if (!offlineOwnerUserId || deps.aborted?.()) {
      throw new Error("オフラインのため送信できません")
    }
    await deps.enqueue(offlineOwnerUserId, { ...item, idempotencyKey })
    throw new QueuedOfflineError()
  }
  const ownerUserId = await deps.readUserId()
  try {
    return await send(idempotencyKey, ownerUserId)
  } catch (error) {
    const queueable = deps.queueable ?? isQueueableSendFailure
    if (!queueable(error) || !ownerUserId || deps.aborted?.()) {
      throw error
    }
    await deps.enqueue(ownerUserId, { ...item, idempotencyKey })
    throw new QueuedOfflineError()
  }
}

// Acknowledge a successful send. Manual discards must use updateFailedOutbox.
export async function removeOutbox(id: number, key?: string): Promise<void> {
  const db = await openDb()
  try {
    await txMutate(db, store => {
      const get = store.get(id)
      get.onsuccess = () => {
        if (get.result && (!key || get.result.idempotencyKey === key)) store.delete(id)
      }
    })
  } finally {
    db.close()
  }
}

export async function clearOutboxForUser(userId: string): Promise<void> {
  const db = await openDb()
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction([STORE, SNAPSHOT_STORE], "readwrite")
      for (const name of [STORE, SNAPSHOT_STORE]) {
        const store = transaction.objectStore(name)
        const keys = store.index("by_user").getAllKeys(userId)
        keys.onsuccess = () => { for (const key of keys.result) store.delete(key) }
      }
      transaction.oncomplete = () => resolve()
      transaction.onabort = () => reject(transaction.error)
    })
  } finally {
    db.close()
  }
}

// Deletes every offline view snapshot across users. The unsent
// outbox lives in a different store and is intentionally untouched.
export async function clearListSnapshots(): Promise<void> {
  const db = await openDb()
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(SNAPSHOT_STORE, "readwrite")
      transaction.objectStore(SNAPSHOT_STORE).clear()
      transaction.oncomplete = () => resolve()
      transaction.onerror = () => reject(transaction.error)
      transaction.onabort = () => reject(transaction.error)
    })
  } finally {
    db.close()
  }
}

export type ListSnapshotEntry<T> = { items: T[]; version: number }

export type SnapshotCasResult<T> =
  | { status: "applied"; version: number }
  | { status: "conflict"; items: T[]; version: number }

export type SnapshotMutateResult<T> =
  | { status: "applied"; items: T[]; version: number }
  | { status: "missing" }

// Last-known list snapshots (e.g. memos) for offline viewing. Scoped per
// user so an account switch never shows another user's list, and cleared on
// sign-out together with the outbox.
//
// The snapshot row's `version` is a shared logical revision — not a
// timestamp — because ordering by write dispatch cannot tell old data from
// new across tabs. Full-list writers carry the revision their data was read
// against (compareAndSwap), so a fetch that started before another tab's
// mutation lands is rejected instead of resurrecting deleted rows.
// Mutations read-modify-write the latest row in one transaction, so two
// tabs serialize on the shared list rather than each writing a diff of
// their own stale copy.
export async function readListSnapshotEntry<T>(
  userId: string,
  name: string,
): Promise<ListSnapshotEntry<T> | null> {
  const db = await openDb()
  try {
    const row = await txStore<{ items?: T[]; version?: number } | undefined>(
      db,
      SNAPSHOT_STORE,
      "readonly",
      (store) => store.get(`${userId}:${name}`),
    )
    if (!row?.items) return null
    return { items: row.items, version: typeof row.version === "number" ? row.version : 0 }
  } finally {
    db.close()
  }
}

export async function readListSnapshot<T>(userId: string, name: string): Promise<T[] | null> {
  return (await readListSnapshotEntry<T>(userId, name))?.items ?? null
}

// Writes `items` only when the stored snapshot is still at `baseVersion` —
// the revision the caller's data was fetched/computed against. A snapshot
// that moved on since (another tab's mutation, or a clear) yields a
// conflict with the current contents so the caller can adopt them.
export async function compareAndSwapListSnapshot<T>(
  userId: string,
  name: string,
  items: T[],
  baseVersion: number,
): Promise<SnapshotCasResult<T>> {
  const db = await openDb()
  try {
    return await new Promise<SnapshotCasResult<T>>((resolve, reject) => {
      const transaction = db.transaction(SNAPSHOT_STORE, "readwrite")
      const store = transaction.objectStore(SNAPSHOT_STORE)
      const key = `${userId}:${name}`
      let outcome: SnapshotCasResult<T> = { status: "applied", version: baseVersion + 1 }
      const get = store.get(key)
      get.onsuccess = () => {
        const existing = get.result as { items?: T[]; version?: number } | undefined
        const existingVersion = typeof existing?.version === "number" ? existing.version : 0
        if (existingVersion !== baseVersion) {
          outcome = { status: "conflict", items: existing?.items ?? [], version: existingVersion }
          return
        }
        store.put({ key, userId, items, version: baseVersion + 1, savedAt: Date.now() })
      }
      transaction.oncomplete = () => resolve(outcome)
      transaction.onerror = () => reject(transaction.error)
      transaction.onabort = () => reject(transaction.error)
    })
  } finally {
    db.close()
  }
}

// Applies `mutate` to the LATEST persisted list inside one transaction and
// commits the result. Tabs serialize on this shared row, so a diff is never
// computed against a copy that another tab already changed.
export async function mutateListSnapshot<T>(
  userId: string,
  name: string,
  mutate: (items: T[]) => T[],
): Promise<SnapshotMutateResult<T>> {
  const db = await openDb()
  try {
    return await new Promise<SnapshotMutateResult<T>>((resolve, reject) => {
      const transaction = db.transaction(SNAPSHOT_STORE, "readwrite")
      const store = transaction.objectStore(SNAPSHOT_STORE)
      const key = `${userId}:${name}`
      let outcome: SnapshotMutateResult<T> = { status: "missing" }
      const get = store.get(key)
      get.onsuccess = () => {
        const existing = get.result as { items?: T[]; version?: number } | undefined
        if (!existing?.items || typeof existing.version !== "number") return
        const items = mutate(existing.items)
        const version = existing.version + 1
        outcome = { status: "applied", items, version }
        store.put({ key, userId, items, version, savedAt: Date.now() })
      }
      transaction.oncomplete = () => resolve(outcome)
      transaction.onerror = () => reject(transaction.error)
      transaction.onabort = () => reject(transaction.error)
    })
  } finally {
    db.close()
  }
}

// Persists one mutation through the full write path: diff against the
// latest shared row first; when there is no row yet, claim it with `seed`
// (the caller's in-memory result) via a base-0 CAS; when another tab wins
// that race, re-apply the diff on the winning contents so this mutation is
// merged rather than dropped. Returns the array that was committed.
export async function persistListMutation<T>(
  userId: string,
  name: string,
  mutate: (items: T[]) => T[],
  seed: T[],
): Promise<T[]> {
  const first = await mutateListSnapshot<T>(userId, name, mutate)
  if (first.status === "applied") return first.items
  const created = await compareAndSwapListSnapshot<T>(userId, name, seed, 0)
  if (created.status === "applied") return seed
  const second = await mutateListSnapshot<T>(userId, name, mutate)
  return second.status === "applied" ? second.items : created.items
}
