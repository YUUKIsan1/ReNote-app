"use client"

import { useEffect } from "react"
import { observeShareAccount, watchPendingShare } from "@/lib/share/pending"
import { readFreshBrowserSessionUserId } from "@/lib/api/client"
import { createSupabaseBrowserClient } from "@/lib/supabase/client"

/** Prepare a query-free capture shell before the first offline share arrives. */
export function ShareShellWarmup() {
  useEffect(() => {
    const stop = watchPendingShare()
    const enabled = process.env.NODE_ENV === "production" && process.env.NEXT_PUBLIC_PWA_SW_ENABLED !== "false" && "serviceWorker" in navigator
    let active = true
    let warmedOwner: string | null = null
    const warm = async () => {
      try {
        if (!enabled || !navigator.onLine) return
        const owner = await readFreshBrowserSessionUserId()
        const registration = await navigator.serviceWorker.ready
        if (!active || !owner || owner === warmedOwner) return
        registration.active?.postMessage({ type: "RENOTE_WARM_SHARE_SHELL" })
        warmedOwner = owner
      } catch { /* An offline or unconfigured session can retry on the next online event. */ }
    }
    const controllerChanged = () => { warmedOwner = null; void warm() }
    const { data } = createSupabaseBrowserClient().auth.onAuthStateChange((event, session) => {
      observeShareAccount(session?.user.id ?? null, event === "SIGNED_OUT")
      if (!session) warmedOwner = null
      // Leave the auth callback before reading a fresh session (auth-js holds its lock).
      if (session) queueMicrotask(() => { void warm() })
    })
    void warm()
    window.addEventListener("online", controllerChanged)
    if (enabled) navigator.serviceWorker.addEventListener("controllerchange", controllerChanged)
    return () => {
      active = false
      data.subscription.unsubscribe()
      window.removeEventListener("online", controllerChanged)
      stop?.()
      if (enabled) navigator.serviceWorker.removeEventListener("controllerchange", controllerChanged)
    }
  }, [])
  return null
}
