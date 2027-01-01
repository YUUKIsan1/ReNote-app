import { PENDING_SHARE, SHARE_OWNER, SHARE_TTL } from "./handoff.ts"

type PendingShare = { owner: string; expires: number; body: string }

export function discardShare() {
  try { window.sessionStorage.removeItem(PENDING_SHARE) } catch { /* Storage disabled. */ }
}

export function pendingShare(owner?: string | null): PendingShare | null {
  try {
    const raw = window.sessionStorage.getItem(PENDING_SHARE)
    if (!raw) return null
    const item = JSON.parse(raw)
    const remaining = item.expires - Date.now()
    if (typeof item.owner === "string" && item.owner && (!owner || item.owner === owner)
      && typeof item.body === "string" && Number.isFinite(item.expires)
      && remaining > 0 && remaining <= SHARE_TTL) return item
  } catch { /* Invalid or inaccessible state is never restored. */ }
  discardShare()
  return null
}

// Only the account marker is shared across tabs. Never use it to authorize a save.
export function observeShareAccount(owner: string | null, signedOut: boolean) {
  // An inconclusive read is not a logout. Removing the marker also clears other tabs.
  if (!owner && !signedOut) return
  if (signedOut) discardShare()
  else pendingShare(owner)
  try {
    if (owner) window.localStorage.setItem(SHARE_OWNER, owner)
    else window.localStorage.removeItem(SHARE_OWNER)
  } catch { /* The share page still accepts manual input. */ }
}

// Also run on the login page while a tab waits for reauthentication.
export function watchPendingShare() {
  const pending = pendingShare()
  if (!pending) return
  const check = () => { pendingShare() }
  const timer = window.setTimeout(check, Math.max(0, pending.expires - Date.now()))
  const changed = (event: StorageEvent) => {
    if (event.key === null || (event.key === SHARE_OWNER && event.newValue !== pending.owner)) discardShare()
  }
  window.addEventListener("storage", changed)
  window.addEventListener("pageshow", check)
  return () => {
    window.clearTimeout(timer)
    window.removeEventListener("storage", changed)
    window.removeEventListener("pageshow", check)
  }
}
