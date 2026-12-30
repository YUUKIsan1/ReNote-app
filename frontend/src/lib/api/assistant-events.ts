// A pulse only. Never put a user, source, input or response on the channel.
const event = "renote:assistant-clear"

export function invalidateAssistant() {
  if (typeof window === "undefined") return
  window.dispatchEvent(new Event(event))
  try {
    const channel = new window.BroadcastChannel(event)
    channel.postMessage(null)
    channel.close()
  } catch {
    try {
      localStorage.setItem(event, String(Date.now()))
      localStorage.removeItem(event)
    } catch {
      /* storage disabled */
    }
  }
}

export function assistantCovered() {
  return (
    document.hidden ||
    !!document.querySelector("[data-lock-covered]") ||
    document.documentElement.hasAttribute("data-lock-away")
  )
}

export function watchAssistant(reset: () => void, refresh: () => void) {
  const storage = (e: StorageEvent) => {
    if (e.key === event && e.newValue) refresh()
  }
  let channel: BroadcastChannel | undefined
  try {
    channel = new window.BroadcastChannel(event)
    channel.onmessage = refresh
  } catch {
    /* storage fallback */
  }
  const observer = new MutationObserver(reset)
  observer.observe(document.documentElement, {
    subtree: true,
    attributes: true,
    attributeFilter: ["data-lock-covered", "data-lock-away"],
  })
  // A visible tab may receive a resume event without ever leaving the page.
  // Keep its editor. Hiding, navigation, bfcache and lock changes still reset it.
  let hidden = document.hidden
  const visibility = () => {
    if (hidden === document.hidden) return
    hidden = document.hidden
    reset()
  }
  const show = (event: PageTransitionEvent) => {
    if (event.persisted) reset()
    else visibility()
  }
  const signals = ["pagehide", "popstate"]
  window.addEventListener(event, refresh)
  for (const signal of signals) window.addEventListener(signal, reset)
  window.addEventListener("storage", storage)
  window.addEventListener("pageshow", show)
  document.addEventListener("visibilitychange", visibility)
  return () => {
    channel?.close()
    observer.disconnect()
    for (const signal of signals) window.removeEventListener(signal, reset)
    window.removeEventListener(event, refresh)
    window.removeEventListener("storage", storage)
    window.removeEventListener("pageshow", show)
    document.removeEventListener("visibilitychange", visibility)
  }
}
