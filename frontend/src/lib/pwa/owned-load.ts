// Owner-pinned list loading for screens that keep an offline snapshot.
//
// The owner is resolved BEFORE the fetch and re-verified before the result
// may be applied: a response that crosses an account switch or sign-out is
// discarded instead of being displayed or persisted under a newer identity.
// A version check covers the other race — a newer local mutation or a
// superseding load landing while this request was in flight.

export type OwnedLoadDeps<T> = {
  // Reads the LIVE session owner (fresh — no shared cache, offline-safe).
  readOwner: () => Promise<string | null>
  // Fetches the list authenticated as the pinned owner.
  fetchForOwner: (owner: string) => Promise<T[]>
  // Fetch used when no owner could be resolved (e.g. signed out).
  fetchDefault: () => Promise<T[]>
  // True while no newer state version has been applied since startVersion.
  isCurrent: (startVersion: number) => boolean
  // When clearly offline (navigator.onLine === false): skip the doomed
  // fetch and let the caller serve its snapshot without a network stall.
  isOffline?: () => boolean
  // Revision of the persisted snapshot read when the fetch STARTS. Callers
  // compare-and-swap the result against it, so a full list that was fetched
  // before another tab's mutation cannot overwrite it on arrival.
  readBaseVersion?: (owner: string) => Promise<number>
}

export type OwnedLoadResult<T> =
  | { status: "applied"; owner: string | null; items: T[]; baseVersion: number }
  | { status: "failed"; owner: string | null; error: unknown }
  | { status: "offline"; owner: string | null }
  | { status: "stale" }

export async function loadOwnedList<T>(
  startVersion: number,
  deps: OwnedLoadDeps<T>,
): Promise<OwnedLoadResult<T>> {
  const owner = await deps.readOwner()
  if (!deps.isCurrent(startVersion)) return { status: "stale" }

  if (deps.isOffline?.()) {
    return { status: "offline", owner }
  }

  const baseVersion = owner && deps.readBaseVersion ? await deps.readBaseVersion(owner) : 0

  try {
    const items = owner ? await deps.fetchForOwner(owner) : await deps.fetchDefault()
    const now = await deps.readOwner()
    if (!deps.isCurrent(startVersion) || now !== owner) return { status: "stale" }
    return { status: "applied", owner, items, baseVersion }
  } catch (error) {
    const now = await deps.readOwner()
    if (!deps.isCurrent(startVersion) || now !== owner) return { status: "stale" }
    return { status: "failed", owner, error }
  }
}

// Snapshot fallback for a failed/offline load. The read is async, so the
// owner and state generation are verified AGAIN after it resolves — a
// snapshot read that crosses an account switch, sign-out, unmount, or a
// newer mutation must not be applied.
export type SnapshotReadDeps<T> = {
  readOwner: () => Promise<string | null>
  readSnapshot: (owner: string) => Promise<T[] | null>
  // True while the caller's generation (version + mounted + session scope)
  // is still the one that requested this fallback.
  isCurrent: () => boolean
}

export type SnapshotReadResult<T> =
  | { status: "applied"; items: T[] }
  | { status: "empty" }
  | { status: "stale" }

export async function resolveListSnapshot<T>(
  owner: string | null,
  deps: SnapshotReadDeps<T>,
): Promise<SnapshotReadResult<T>> {
  const snapshot = owner ? await deps.readSnapshot(owner) : null
  const now = await deps.readOwner()
  if (!deps.isCurrent() || now !== owner) return { status: "stale" }
  return snapshot && snapshot.length > 0
    ? { status: "applied", items: snapshot }
    : { status: "empty" }
}

// Verify identity and generation AFTER an async snapshot write, right
// before the result is displayed. IndexedDB transactions can block behind
// other writers, so the session may have switched or signed out while the
// write was waiting — content fetched or committed under the old identity
// must be discarded rather than shown to the new one.
export type SnapshotWriteCheck = {
  readOwner: () => Promise<string | null>
  isCurrent: () => boolean
}

export async function isStillCurrentOwner(
  owner: string | null,
  deps: SnapshotWriteCheck,
): Promise<boolean> {
  const now = await deps.readOwner()
  return deps.isCurrent() && now === owner
}

// With offline snapshots paused () a failed load has no fallback copy,
// so the caller keeps whatever is already on screen — but only when that
// list provably belongs to the same owner. An account switch or sign-out
// must clear it, or the previous user's rows stay visible (and mutable)
// under the new session.
export function canKeepListOnFailure(
  displayedOwner: string | null,
  failedOwner: string | null,
): boolean {
  return displayedOwner === failedOwner
}

export type SnapshotPersistResult<T> =
  | { status: "persisted"; items: T[] }
  | { status: "cache_failed"; items: T[] }

// Runs the snapshot persist but never throws: the API call already
// succeeded, so a failed offline cache write (full disk, aborted
// transaction) must not turn the whole operation into an error or make a
// successful POST look retryable. On failure the caller falls back to its
// in-memory diff.
export async function tryPersistListSnapshot<T>(
  persist: () => Promise<T[]>,
  fallback: () => T[],
): Promise<SnapshotPersistResult<T>> {
  try {
    return { status: "persisted", items: await persist() }
  } catch {
    return { status: "cache_failed", items: fallback() }
  }
}

// Commit a successful API mutation to the in-memory list FIRST, then to
// the shared snapshot in the background. Applying before the IndexedDB
// wait is what keeps concurrent mutations correct: the next mutation diffs
// against a list that already includes this one, and a blocked or aborted
// snapshot write can never rewind displayed state or hold the caller's
// handler. The committed snapshot contents are still applied afterwards
// (they may carry other tabs' changes), guarded by identity + generation.
export type ListMutationDeps<T> = SnapshotWriteCheck & {
  // The owner this list is pinned to (from loadOwnedList); null = no
  // identity, apply locally only.
  owner: string | null
  // The current in-memory list, read synchronously at apply time.
  readMemory: () => T[]
  apply: (items: T[]) => void
  // Persists `mutate` against the shared snapshot and resolves with the
  // committed array; `seed` is the in-memory result for the first write.
  // Snapshot failures are the caller's problem to absorb (e.g. via
  // tryPersistListSnapshot) — a throw here only skips the final apply.
  persist: (owner: string, mutate: (items: T[]) => T[], seed: T[]) => Promise<T[]>
}

export async function runListMutation<T>(
  mutate: (items: T[]) => T[],
  deps: ListMutationDeps<T>,
): Promise<void> {
  const owner = deps.owner
  if (!owner) {
    deps.apply(mutate(deps.readMemory()))
    return
  }
  if ((await deps.readOwner()) !== owner) return
  deps.apply(mutate(deps.readMemory()))
  void deps
    .persist(owner, mutate, deps.readMemory())
    .then(async (persisted) => {
      if (!(await isStillCurrentOwner(owner, deps))) return
      deps.apply(persisted)
    })
    .catch(() => {
      // The API call already succeeded and the in-memory diff is applied;
      // a failed snapshot write only means the offline copy is stale.
    })
}
