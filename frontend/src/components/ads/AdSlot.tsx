"use client"

import { useCallback, useState } from "react"
import { AdSenseUnit } from "@/components/ads/AdSenseUnit"
import { useAdSenseRuntimeStatus } from "@/components/ads/AdSenseProvider"
import { getAdSensePlacementConfig, type AdPlacement } from "@/lib/ads/ad-config"
import { resolveAdSlotRenderState } from "@/lib/ads/ad-slot-state"
import { isAdSenseEnabled, isAdSlotsEnabled } from "@/lib/launch-flags"

export type { AdPlacement } from "@/lib/ads/ad-config"

export function AdSlot({
  label = "広告枠",
  size = "banner",
  placement,
}: {
  label?: string
  size?: "banner" | "rectangle" | "inline"
  placement?: AdPlacement
}) {
  const runtimeStatus = useAdSenseRuntimeStatus()
  const [unavailable, setUnavailable] = useState(false)
  const hideUnavailableUnit = useCallback(() => setUnavailable(true), [])

  const sizeClass =
    size === "rectangle"
      ? "min-h-40"
      : size === "inline"
        ? "min-h-16"
        : "min-h-24"

  const config = placement ? getAdSensePlacementConfig(placement) : null
  const renderState = resolveAdSlotRenderState({
    adsenseEnabled: isAdSenseEnabled(),
    nodeEnv: process.env.NODE_ENV,
    placementConfigured: config !== null,
    runtimeStatus,
    slotsEnabled: isAdSlotsEnabled(),
    unavailable,
  })

  if (renderState === "hidden") return null

  if (renderState === "placeholder") {
    return (
      <aside
        aria-label={label}
        className={`flex ${sizeClass} w-full items-center justify-center rounded-xl border border-dashed border-border-default bg-secondary/80 px-4 text-center`}
        data-ad-placement={placement}
        data-ad-slot={size}
      >
        <div>
          <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-text-muted">
            Ad Slot
          </p>
          <p className="mt-1 text-xs text-text-muted">{label}（配信は後続）</p>
        </div>
      </aside>
    )
  }

  if (renderState === "loading") {
    return <div aria-hidden className={`${sizeClass} w-full`} data-ad-placement={placement} />
  }

  if (!config) return null

  return (
    <aside
      aria-label={label}
      className={`min-w-0 ${sizeClass} w-full rounded-xl border border-border-default px-4 py-2 text-center`}
      data-ad-placement={placement}
      data-ad-slot={size}
    >
      <p className="mb-2 text-[10px] font-semibold text-text-muted">広告</p>
      <AdSenseUnit config={config} onUnavailable={hideUnavailableUnit} />
    </aside>
  )
}
