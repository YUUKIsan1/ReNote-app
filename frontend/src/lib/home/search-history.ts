const prefix = "renote:search-history:v1:"
const maxItems = 8

export function readSearchHistory(owner: string): string[] {
  try {
    const list: unknown = JSON.parse(window.localStorage.getItem(prefix + owner) ?? "[]")
    if (Array.isArray(list)) {
      return list.filter(item => typeof item === "string" && item.trim() && [...item].length <= 100).slice(0, maxItems)
    }
  } catch { /* History is optional when storage is unavailable. */ }
  return []
}

export function updateSearchHistory(owner: string, term: string, remove = false) {
  const query = term.trim()
  const rest = readSearchHistory(owner).filter(item => item !== query)
  const next = remove || !query || [...query].length > 100 ? rest : [query, ...rest].slice(0, maxItems)
  try {
    if (next.length) window.localStorage.setItem(prefix + owner, JSON.stringify(next))
    else window.localStorage.removeItem(prefix + owner)
  } catch { /* Storage may be disabled. */ }
  return next
}

export function clearSearchHistory(owner: string | null) {
  try {
    const storage = window.localStorage
    if (owner) return storage.removeItem(prefix + owner)
    // If sign-out cannot identify the session, clear only ReNote search histories.
    for (let index = storage.length - 1; index >= 0; index--) {
      const key = storage.key(index)
      if (key?.startsWith(prefix)) storage.removeItem(key)
    }
  } catch { /* Do not block sign-out. */ }
}
