import { PENDING_SHARE, SHARE_TTL } from "./handoff.ts"

type PendingShare = { id: string; owner: string; expires: number; body: string }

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
