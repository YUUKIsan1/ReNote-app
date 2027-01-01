import { SHARE_OWNER } from "./handoff.ts"
import { discardShare, pendingShare } from "./storage.ts"
import { reconcileEditor } from "./editor.ts"

// Only the account marker is shared across tabs. Never use it to authorize a save.
export function observeShareAccount(owner: string | null, signedOut: boolean) {
  // An inconclusive read is not a logout. Removing the marker also clears other tabs.
  if (!owner && !signedOut) return
  reconcileEditor(signedOut ? null : owner)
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
  const check = () => { pendingShare() }
  const timer = pending && window.setTimeout(check, Math.max(0, pending.expires - Date.now()))
  const changed = (event: StorageEvent) => {
    if (event.key !== null && event.key !== SHARE_OWNER) return
    const owner = event.newValue
    reconcileEditor(owner)
    if (!owner) discardShare()
    else pendingShare(owner)
  }
  window.addEventListener("storage", changed)
  window.addEventListener("pageshow", check)
  return () => {
    if (timer !== null) window.clearTimeout(timer)
    window.removeEventListener("storage", changed)
    window.removeEventListener("pageshow", check)
  }
}
