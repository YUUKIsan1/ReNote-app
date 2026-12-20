import { peekBrowserSessionUserId, readBrowserSessionUserId } from "@/lib/api/client"
import {
  buildVisitedParams,
  dropInvalidVisited,
  dropVisitedByEntity,
  parseLastVisited,
  recordVisit,
  storageKey,
  type InvalidVisitedRef,
  type LastVisitedMap,
  type VisitedKind,
} from "@/lib/last-visited/records"

function currentStorageKey(): string | null {
  const accountKey = peekBrowserSessionUserId()
  return accountKey ? storageKey(accountKey) : null
}

function readMap(key: string): LastVisitedMap {
  try {
    return parseLastVisited(window.localStorage.getItem(key))
  } catch {
    return {}
  }
}

function writeMap(key: string, map: LastVisitedMap) {
  try {
    window.localStorage.setItem(key, JSON.stringify(map))
  } catch {
    // Storage unavailable — the visit simply is not persisted.
  }
}

export function recordEntityVisit(projectId: string, kind: VisitedKind, entityId: string) {
  if (typeof window === "undefined") return
  const key = currentStorageKey()
  if (!key) return
  writeMap(key, recordVisit(readMap(key), projectId, kind, entityId, new Date()))
}

// Awaits the session read — a sync peek would see a null accountKey while the
// first session read is still in flight and silently send no visited refs.
export async function visitedQueryParamsAsync(): Promise<string[]> {
  if (typeof window === "undefined") return []
  let accountKey: string | null = null
  try {
    accountKey = await readBrowserSessionUserId()
  } catch {
    return []
  }
  if (!accountKey) return []
  return buildVisitedParams(readMap(storageKey(accountKey)))
}

// Drops the stored ref for an entity the detail page reported as gone (404).
// Network failures keep the record — the entity may still exist.
export function dropVisitedEntity(kind: VisitedKind, entityId: string) {
  if (typeof window === "undefined") return
  const key = currentStorageKey()
  if (!key) return
  const { map, changed } = dropVisitedByEntity(readMap(key), kind, entityId)
  if (changed) writeMap(key, map)
}

export function dropInvalidVisitedRefs(refs: InvalidVisitedRef[]) {
  if (typeof window === "undefined" || refs.length === 0) return
  const key = currentStorageKey()
  if (!key) return
  const { map, changed } = dropInvalidVisited(readMap(key), refs)
  if (changed) writeMap(key, map)
}
