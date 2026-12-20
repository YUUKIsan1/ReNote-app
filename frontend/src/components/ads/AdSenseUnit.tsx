"use client"

import { useEffect, useRef } from "react"
import type { AdSensePlacementConfig } from "@/lib/ads/ad-config"
import { isUnfilledAdStatus } from "@/lib/ads/ad-slot-state"

declare global {
  interface Window {
    adsbygoogle?: Record<string, unknown>[]
  }
}

export function AdSenseUnit({
  config,
  onUnavailable,
}: {
  config: AdSensePlacementConfig
  onUnavailable(): void
}) {
  const elementRef = useRef<HTMLModElement>(null)
  const requestedRef = useRef(false)

  useEffect(() => {
    const adElement = elementRef.current
    if (!adElement) return

    function hideWhenUnfilled() {
      if (isUnfilledAdStatus(adElement?.dataset.adStatus)) onUnavailable()
    }

    hideWhenUnfilled()
    const observer = new MutationObserver(hideWhenUnfilled)
    observer.observe(adElement, { attributeFilter: ["data-ad-status"], attributes: true })
    return () => observer.disconnect()
  }, [onUnavailable])

  useEffect(() => {
    if (requestedRef.current) return
    requestedRef.current = true

    try {
      const queue = window.adsbygoogle ?? []
      window.adsbygoogle = queue
      queue.push({})
    } catch {
      onUnavailable()
    }
  }, [onUnavailable])

  return (
    <ins
      className="adsbygoogle block w-full"
      data-ad-client={config.clientId}
      data-ad-format={config.format}
      data-ad-slot={config.slotId}
      data-full-width-responsive="true"
      ref={elementRef}
    />
  )
}
