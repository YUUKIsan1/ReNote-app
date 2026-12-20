// Last-opened entity records kept in localStorage as ID references only —
// one entry per project, keyed per account. Pure functions (no browser or
// @/ imports) so node --test can exercise them directly.

export const LAST_VISITED_PREFIX = "renote.last_visited."

export type VisitedKind = "document" | "task" | "memo"
const VISITED_KIND_SET = new Set<string>(["document", "task", "memo"])

export interface LastVisitedEntry {
  kind: VisitedKind
  id: string
  at: string
}

export type LastVisitedMap = Record<string, LastVisitedEntry>

// Mirrors the API's invalid_visited entries.
export interface InvalidVisitedRef {
  project_id: string
  kind: string
  entity_id: string
}

const NUMERIC_ID = /^\d+$/

function toValidEntry(value: unknown): LastVisitedEntry | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null
  const entry = value as Record<string, unknown>
  const kind = typeof entry.kind === "string" ? entry.kind : ""
  const id = typeof entry.id === "string" || typeof entry.id === "number" ? String(entry.id) : ""
  if (!VISITED_KIND_SET.has(kind) || !NUMERIC_ID.test(id)) return null
  return { kind: kind as VisitedKind, id, at: typeof entry.at === "string" ? entry.at : "" }
}

export function storageKey(accountKey: string): string {
  return `${LAST_VISITED_PREFIX}${accountKey}`
}

// Corrupt JSON or malformed entries degrade to absence, never a crash —
// an unreadable record simply means no visited params are sent.
export function parseLastVisited(raw: string | null): LastVisitedMap {
  if (!raw) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return {}
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {}
  const map: LastVisitedMap = {}
  for (const [projectId, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (!NUMERIC_ID.test(projectId)) continue
    const entry = toValidEntry(value)
    if (entry) map[projectId] = entry
  }
  return map
}

export function recordVisit(
  map: LastVisitedMap,
  projectId: string,
  kind: VisitedKind,
  entityId: string,
  now: Date,
): LastVisitedMap {
  return { ...map, [projectId]: { kind, id: entityId, at: now.toISOString() } }
}

const MAX_VISITED_PARAMS = 20

function entryTimestamp(entry: LastVisitedEntry): number {
  const time = Date.parse(entry.at)
  return Number.isFinite(time) ? time : Number.NEGATIVE_INFINITY
}

// The server caps visited refs — send the most recent first so a newly opened
// project is never crowded out by older entries. Ties break on projectId for
// a stable order; unparsable timestamps sort oldest.
export function buildVisitedParams(map: LastVisitedMap): string[] {
  return Object.entries(map)
    .sort(([aPid, a], [bPid, b]) => {
      const diff = entryTimestamp(b) - entryTimestamp(a)
      if (diff > 0) return 1
      if (diff < 0) return -1
      return Number(aPid) - Number(bPid)
    })
    .slice(0, MAX_VISITED_PARAMS)
    .map(([projectId, entry]) => `${projectId}:${entry.kind}:${entry.id}`)
}

// Server-echoed invalid refs are the only deletion ground, and only when the
// stored kind/id still matches — a record updated while the response was in
// flight must not be swept along.
export function dropInvalidVisited(
  map: LastVisitedMap,
  invalid: InvalidVisitedRef[],
): { map: LastVisitedMap; changed: boolean } {
  let changed = false
  const next = { ...map }
  for (const ref of invalid) {
    const stored = next[ref.project_id]
    if (stored && stored.kind === ref.kind && stored.id === ref.entity_id) {
      delete next[ref.project_id]
      changed = true
    }
  }
  return { map: next, changed }
}

// Removes the stored ref for an entity regardless of which project owns it —
// used when the detail view itself reports the entity is gone.
export function dropVisitedByEntity(
  map: LastVisitedMap,
  kind: VisitedKind,
  entityId: string,
): { map: LastVisitedMap; changed: boolean } {
  let changed = false
  const next = { ...map }
  for (const [projectId, entry] of Object.entries(next)) {
    if (entry.kind === kind && entry.id === entityId) {
      delete next[projectId]
      changed = true
    }
  }
  return { map: next, changed }
}
