"use client"

import { SerwistProvider } from "@serwist/turbopack/react"
import { hasSupabasePublicEnv } from "@/lib/supabase/env"
import { ShareShellWarmup } from "./ShareShellWarmup"
import { UpdatePrompt } from "./UpdatePrompt"
// Registers the beforeinstallprompt/appinstalled listeners as part of the
// app-startup client bundle so a prompt fired before the settings route
// loads is still captured.
import "@/lib/pwa/use-install-prompt"

export function PwaProvider({ children }: { children: React.ReactNode }) {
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
      {/* Session-only helpers must not interrupt a public reader without auth configuration. */}
      {hasSupabasePublicEnv() && (
        <>
          <UpdatePrompt />
          <ShareShellWarmup />
        </>
      )}
    </SerwistProvider>
  )
}
