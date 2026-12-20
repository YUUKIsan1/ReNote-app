"use client"

import Script from "next/script"
import { createContext, useContext, useEffect, useState, useSyncExternalStore } from "react"
import { usePathname } from "next/navigation"
import { adConsentStore } from "@/lib/ads/consent-store"
import { adsenseScriptSrc, getAdSenseScriptClientId } from "@/lib/ads/ad-config"
import type { AdSenseRuntimeStatus } from "@/lib/ads/ad-slot-state"
import { canRequestAdForPath } from "@/lib/ads/runtime-gate"
import type { AdConsentStatus } from "@/lib/ads/request-gate"

const AdSenseRuntimeContext = createContext<AdSenseRuntimeStatus>("blocked")
const SCRIPT_LOAD_TIMEOUT_MS = 10_000

function AdSenseScript({
  clientId,
  onError,
  onReady,
}: {
  clientId: string
  onError(): void
  onReady(): void
}) {
  return (
    <Script
      crossOrigin="anonymous"
      id="renote-adsense-script"
      onError={onError}
      onReady={onReady}
      src={adsenseScriptSrc(clientId)}
      strategy="afterInteractive"
    />
  )
}

export function useAdSenseRuntimeStatus() {
  return useContext(AdSenseRuntimeContext)
}

export function AdSenseProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname()
  const consentStatus = useSyncExternalStore<AdConsentStatus>(
    adConsentStore.subscribe,
    adConsentStore.getStatus,
    () => "pending" as const,
  )
  const [scriptStatus, setScriptStatus] = useState<Exclude<AdSenseRuntimeStatus, "blocked">>(
    "loading",
  )
  const clientId = getAdSenseScriptClientId()
  const canLoadScript = canRequestAdForPath({
    consentStatus,
    pathname,
    placementConfigured: clientId !== null,
  })
  const runtimeStatus: AdSenseRuntimeStatus = canLoadScript ? scriptStatus : "blocked"

  useEffect(() => {
    if (!canLoadScript || scriptStatus !== "loading") return

    const timeoutId = window.setTimeout(() => setScriptStatus("error"), SCRIPT_LOAD_TIMEOUT_MS)
    return () => window.clearTimeout(timeoutId)
  }, [canLoadScript, scriptStatus])

  return (
    <AdSenseRuntimeContext.Provider value={runtimeStatus}>
      {children}
      {canLoadScript && clientId ? (
        <AdSenseScript
          clientId={clientId}
          onError={() => setScriptStatus("error")}
          onReady={() => setScriptStatus("ready")}
        />
      ) : null}
    </AdSenseRuntimeContext.Provider>
  )
}
