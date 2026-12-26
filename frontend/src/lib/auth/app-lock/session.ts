import { needsLock } from "./policy.ts"
import { currentLock, readLock, watchLock, type LockSettings } from "./store.ts"

export type LockView = {
  owner: string
  lock: LockSettings | null
  locked: boolean
  attempt: number
  unlock: () => void
}

const signal = "renote:app-lock-signal:"
const configured = "renote:app-lock-configured"

// Sent only after setting a new PIN locally. No secrets or unlock flags in storage.
export function pinConfigured(owner: string) {
  window.dispatchEvent(new CustomEvent(configured, { detail: owner }))
}

export function observeLock(owner: string, render: (view: LockView) => void) {
  let active = true
  let locked = true
  let attempt = 0
  let salt: string | undefined
  let hiddenAt: number | null = document.hidden ? Date.now() : null
  const name = signal + owner
  let channel: BroadcastChannel | undefined
  try { channel = new BroadcastChannel(name) } catch { /* Use storage events instead. */ }

  function publish() {
    const state = locked ? "lock" : "unlock"
    if (channel) channel.postMessage(state)
    else {
      try {
        // A pulse, never read during startup. The value contains no unlock state.
        const key = name + ":" + state
        window.localStorage.setItem(key, "1")
        window.localStorage.removeItem(key)
      } catch { /* The local lock still works. */ }
    }
  }

  function refresh() {
    if (!active) return
    let lock: LockSettings | null
    try {
      lock = readLock(owner)
      if (lock?.salt !== salt) locked = !!lock
      salt = lock?.salt
      if (!lock) locked = false
    } catch {
      // Do not reveal protected content if the record is damaged.
      lock = null
      salt = undefined
      locked = true
    }
    const version = salt
    const started = attempt
    render({ owner, lock, locked, attempt, unlock: () => {
      if (!active || !version || version !== salt || started !== attempt || !locked || document.hidden) return
      currentLock(owner, version)
      transition(false, true)
    } })
    return lock
  }

  function transition(next: boolean, send: boolean) {
    if (!active || !salt) return
    if (next) attempt++
    locked = next
    if (!locked && document.hidden) hiddenAt = Date.now()
    refresh()
    if (send) publish()
  }

  function receive(message: unknown) {
    if (message === "lock" || message === "unlock") {
      refresh()
      transition(message === "lock", false)
    }
  }
  function storage(event: StorageEvent) {
    if (event.newValue && event.key?.startsWith(name + ":")) receive(event.key.slice(name.length + 1))
  }
  function onConfigured(event: Event) {
    if ((event as CustomEvent).detail === owner) {
      refresh()
      transition(false, true)
    }
  }

  function hide() {
    // Revoke in-flight checks immediately. A normal settings refresh (including
    // the write from checkPin) must not invalidate the current attempt.
    if (hiddenAt === null && locked) attempt++
    hiddenAt ??= Date.now()
    if (salt) document.documentElement.dataset.lockAway = ""
  }
  function resume() {
    if (document.hidden) return
    const lock = refresh()
    if (lock && !locked && hiddenAt !== null && needsLock(lock.delay, hiddenAt, Date.now())) {
      transition(true, true)
    }
    hiddenAt = null
    // React commits the opaque dialog before the cover is lifted by the boundary.
  }
  function visibility() {
    if (document.hidden) hide()
    else resume()
  }

  if (channel) channel.onmessage = event => receive(event.data)
  else window.addEventListener("storage", storage)
  const stop = watchLock(owner, refresh)
  window.addEventListener(configured, onConfigured)
  document.addEventListener("visibilitychange", visibility)
  window.addEventListener("pagehide", hide)
  window.addEventListener("pageshow", resume)
  refresh()
  return () => {
    active = false
    stop()
    channel?.close()
    window.removeEventListener("storage", storage)
    window.removeEventListener(configured, onConfigured)
    document.removeEventListener("visibilitychange", visibility)
    window.removeEventListener("pagehide", hide)
    window.removeEventListener("pageshow", resume)
    delete document.documentElement.dataset.lockAway
  }
}
