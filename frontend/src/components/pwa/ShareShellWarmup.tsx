"use client"

import { useEffect } from "react"
import { readFreshBrowserSessionUserId } from "@/lib/api/client"
import { createSupabaseBrowserClient } from "@/lib/supabase/client"

/** Prepare a query-free capture shell before the first offline share arrives. */
export function ShareShellWarmup() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production" || process.env.NEXT_PUBLIC_PWA_SW_ENABLED === "false" || !("serviceWorker" in navigator)) return
    let active = true
    let warmedOwner: string | null = null
    const warm = async () => {
      try {
        if (!navigator.onLine) return
        const owner = await readFreshBrowserSessionUserId()
        const registration = await navigator.serviceWorker.ready
        if (!active || !owner || owner === warmedOwner) return
        registration.active?.postMessage({ type: "RENOTE_WARM_SHARE_SHELL" })
        warmedOwner = owner
      } catch { /* An offline or unconfigured session can retry on the next online event. */ }
    }
    const controllerChanged = () => { warmedOwner = null; void warm() }
    const { data } = createSupabaseBrowserClient().auth.onAuthStateChange((_event, session) => {
      if (!session) warmedOwner = null
      // Leave the auth callback before reading a fresh session (auth-js holds its lock).
      if (session) queueMicrotask(() => { void warm() })
    })
    void warm()
    window.addEventListener("online", controllerChanged)
    navigator.serviceWorker.addEventListener("controllerchange", controllerChanged)
    return () => {
      active = false
      data.subscription.unsubscribe()
      window.removeEventListener("online", controllerChanged)
      navigator.serviceWorker.removeEventListener("controllerchange", controllerChanged)
    }
  }, [])
  return null
}
