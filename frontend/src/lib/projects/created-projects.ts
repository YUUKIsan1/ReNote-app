// Confirmed POST references only. No Project names, bodies or credentials.
const PREFIX = "renote.project-creations."
const TTL_MS = 5 * 60_000
const LIMIT = 20
const memory = new Map<string, { id: string; expiresAt: number }[]>()
const validId = (id: unknown): id is string => typeof id === "string" && /^\d{1,32}$/.test(id)

function references(owner: string, now: number) {
  let refs = memory.get(owner)
  if (!refs) {
    refs = []
    try {
      const raw = window.sessionStorage.getItem(PREFIX + owner)
      const parsed: unknown = raw && raw.length <= 5000 ? JSON.parse(raw) : []
      if (Array.isArray(parsed)) for (const row of parsed.slice(-LIMIT)) {
        if (Array.isArray(row) && validId(row[0]) && Number.isSafeInteger(row[1])) refs.push({ id: row[0], expiresAt: row[1] })
      }
    } catch { /* Storage unavailable: keep this tab's references in memory. */ }
  }
  const fresh = [...new Map(refs.filter(ref => ref.expiresAt > now && ref.expiresAt <= now + TTL_MS).map(ref => [ref.id, ref])).values()].slice(-LIMIT)
  memory.set(owner, fresh)
  return fresh
}
function save(owner: string, refs: { id: string; expiresAt: number }[]) {
  memory.set(owner, refs)
  try {
    if (refs.length) window.sessionStorage.setItem(PREFIX + owner, JSON.stringify(refs.map(ref => [ref.id, ref.expiresAt])))
    else window.sessionStorage.removeItem(PREFIX + owner)
  } catch { /* A confirmed POST must not fail because storage is full. */ }
}

export function createdProjectIds(owner: string, now = Date.now()): string[] {
  return references(owner, now).map(ref => ref.id)
}
export function rememberCreatedProject(owner: string, id: string, now = Date.now()): void {
  if (!validId(id)) return
  save(owner, [...references(owner, now).filter(ref => ref.id !== id), { id, expiresAt: now + TTL_MS }].slice(-LIMIT))
}
export function forgetCreatedProject(owner: string, id: string): void {
  save(owner, references(owner, Date.now()).filter(ref => ref.id !== id))
}
export function clearCreatedProjects(storage?: Storage): void {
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
