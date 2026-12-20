"use client"

import { useEffect } from "react"
import { SerwistProvider } from "@serwist/turbopack/react"
import { UpdatePrompt } from "./UpdatePrompt"
import { clearListSnapshots } from "@/lib/pwa/outbox"
// Registers the beforeinstallprompt/appinstalled listeners as part of the
// app-startup client bundle so a prompt fired before the settings route
// loads is still captured.
import "@/lib/pwa/use-install-prompt"

export function PwaProvider({ children }: { children: React.ReactNode }) {
  // One-time cleanup of legacy offline view snapshots on app startup
  // () — runs for every entry page and auth state. The unsent outbox
  // lives in a separate store and is intentionally kept.
  useEffect(() => {
    void clearListSnapshots().catch((error) => {
      console.error("[pwa] failed to clear view snapshots", error)
    })
  }, [])

  return (
    <SerwistProvider
      swUrl="/serwist/sw.js"
      disable={
        process.env.NEXT_PUBLIC_PWA_SW_ENABLED === "false" ||
        process.env.NODE_ENV !== "production"
      }
      // cacheOnNavigation (default true) would keep private pages on the device.
      cacheOnNavigation={false}
      // reloadOnOnline (default true) would wipe in-progress input.
      reloadOnOnline={false}
      options={{ scope: "/", updateViaCache: "none" }}
    >
      {children}
      <UpdatePrompt />
    </SerwistProvider>
  )
}
