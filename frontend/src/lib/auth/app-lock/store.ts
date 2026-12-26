import { createPin, iterations, matchesPin, type Pin } from "./pin.ts"
import { failedAttempt, minutes, resetAttempts, type Delay } from "./policy.ts"

export type LockSettings = Pin & typeof resetAttempts & { delay: Delay; credential?: string }
const prefix = "renote:app-lock:v1:"
const changed = "renote:app-lock-change"
export const lockKey = (owner: string) => prefix + owner

export function readLock(owner: string): LockSettings | null {
  const raw = window.localStorage.getItem(lockKey(owner))
  if (raw === null) return null
  const data: LockSettings = JSON.parse(raw)
  if (data.iterations !== iterations || ![4, 5, 6].includes(data.digits)
    || !minutes.includes(data.delay) || typeof data.salt !== "string" || atob(data.salt).length !== 16
    || typeof data.hash !== "string" || atob(data.hash).length !== 32
    || !Number.isSafeInteger(data.failures) || !Number.isSafeInteger(data.until)) {
    throw new Error("Unreadable lock settings")
  }
  return data
}

export function watchLock(owner: string, refresh: () => void) {
  const storage = (event: StorageEvent) => {
    if (event.key === null || event.key === lockKey(owner)) refresh()
  }
  window.addEventListener(changed, refresh)
  window.addEventListener("storage", storage)
  return () => {
    window.removeEventListener(changed, refresh)
    window.removeEventListener("storage", storage)
  }
}

function save(owner: string, data: LockSettings) {
  window.localStorage.setItem(lockKey(owner), JSON.stringify(data))
  window.dispatchEvent(new Event(changed))
}

export function disableLock(owner: string, salt: string) {
  currentLock(owner, salt)
  window.localStorage.removeItem(lockKey(owner))
  window.dispatchEvent(new Event(changed))
}

export function clearAppLock(owner: string | null) {
  try {
    const storage = window.localStorage
    if (owner) storage.removeItem(lockKey(owner))
    else {
      for (let i = storage.length - 1; i >= 0; i--) {
        const key = storage.key(i)
        if (key?.startsWith(prefix)) storage.removeItem(key)
      }
    }
    window.dispatchEvent(new Event(changed))
  } catch { /* Storage failures must not block sign-out. */ }
}

export function currentLock(owner: string, salt: string) {
  const current = readLock(owner)
  if (!current || current.salt !== salt) throw new Error("Lock changed")
  return current
}

export async function enableLock(owner: string, value: string, signal?: AbortSignal) {
  const pin = await createPin(value)
  signal?.throwIfAborted()
  if (readLock(owner)) throw new Error("Already enabled")
  save(owner, { ...pin, delay: 5, ...resetAttempts })
}

export function updateLock(owner: string, salt: string, patch: Pin | { delay: Delay } | { credential?: string }) {
  save(owner, { ...currentLock(owner, salt), ...patch })
}

// Re-read after derivation so a sign-out or PIN change cannot be undone by a late result.
export async function checkPin(owner: string, salt: string, value: string) {
  async function check() {
    const lock = currentLock(owner, salt)
    if (lock.until > Date.now()) return false
    const ok = await matchesPin(value, lock)
    const latest = currentLock(owner, salt)
    if (latest.until > Date.now()) return false
    save(owner, { ...latest, ...(ok ? resetAttempts : failedAttempt(latest.failures, Date.now())) })
    return ok
  }
  // Serialize concurrent attempts across same-origin tabs where Web Locks is available.
  return navigator.locks ? navigator.locks.request(lockKey(owner), check) : check()
}
