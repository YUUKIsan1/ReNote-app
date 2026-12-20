// Confirmed deletion references only: no Project title, body, or credential.
const PREFIX = "renote.project-deletions."
const LIMIT = 100
const memory = new Map<string, Set<string>>()
const validId = (id: unknown): id is string => typeof id === "string" && /^\d{1,32}$/.test(id)

function deletedIds(owner: string): Set<string> {
  const ids = memory.get(owner) ?? new Set<string>()
  try {
    const raw = window.sessionStorage.getItem(PREFIX + owner)
    const parsed: unknown = raw && raw.length <= 5000 ? JSON.parse(raw) : []
    if (Array.isArray(parsed)) for (const id of parsed.slice(-LIMIT)) if (validId(id)) ids.add(id)
  } catch { /* Storage unavailable: keep the current tab's confirmed deletions. */ }
  const bounded = new Set([...ids].slice(-LIMIT))
  memory.set(owner, bounded)
  return bounded
}

export function excludeDeletedProjects<T extends { id: string }>(owner: string | null, projects: T[]): T[] {
  if (owner === null) return projects
  const ids = deletedIds(owner)
  return projects.filter(project => !ids.has(project.id))
}

export function rememberDeletedProject(owner: string, id: string): void {
  if (!validId(id)) return
  const ids = deletedIds(owner)
  ids.delete(id)
  ids.add(id)
  const bounded = new Set([...ids].slice(-LIMIT))
  memory.set(owner, bounded)
  try { window.sessionStorage.setItem(PREFIX + owner, JSON.stringify([...bounded])) }
  catch { /* A committed DELETE must not fail because storage is full. */ }
}

export function clearDeletedProjects(storage?: Storage): void {
  memory.clear()
  try {
    const store = storage ?? window.sessionStorage
    const keys: string[] = []
    for (let i = 0; i < store.length; i++) {
      const key = store.key(i)
      if (key?.startsWith(PREFIX)) keys.push(key)
    }
    for (const key of keys) store.removeItem(key)
  } catch { /* Sign-out must continue even if storage is unavailable. */ }
}
