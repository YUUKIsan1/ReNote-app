import { PENDING_SHARE, SHARE_TTL } from "./handoff.ts"

type PendingShare = { id: string; owner: string; expires: number; body: string }

// A timer can fire just before the wall-clock deadline. Keep the original
// deadline and let cleanup cancel the most recently scheduled callback.
export function scheduleShareExpiry(expires: number, expire: () => void) {
  const check = () => {
    const remaining = expires - Date.now()
    if (remaining > 0) timer = window.setTimeout(check, remaining)
    else expire()
  }
  let timer = window.setTimeout(check, Math.max(0, expires - Date.now()))
  return () => window.clearTimeout(timer)
}

export function discardShare(id?: string) {
  try {
    if (id !== undefined) {
      const raw = window.sessionStorage.getItem(PENDING_SHARE)
      if (!raw || JSON.parse(raw).id !== id) return
    }
    window.sessionStorage.removeItem(PENDING_SHARE)
  } catch { /* Storage disabled. */ }
}

export function pendingShare(owner?: string | null): PendingShare | null {
  try {
    const raw = window.sessionStorage.getItem(PENDING_SHARE)
    if (!raw) return null
    const item = JSON.parse(raw)
    const remaining = item.expires - Date.now()
    if (typeof item.owner === "string" && item.owner && (!owner || item.owner === owner)
      && typeof item.body === "string" && Number.isFinite(item.expires)
      && remaining > 0 && remaining <= SHARE_TTL) {
      // Older installed workers wrote the same payload without an identifier.
      if (typeof item.id !== "string" || !item.id) {
        item.id = crypto.randomUUID()
        window.sessionStorage.setItem(PENDING_SHARE, JSON.stringify(item))
      }
      return item
    }
  } catch { /* Invalid or inaccessible state is never restored. */ }
  discardShare()
  return null
}
