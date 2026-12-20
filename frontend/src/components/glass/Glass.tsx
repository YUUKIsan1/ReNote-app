"use client"

import { lazy, Suspense, useSyncExternalStore } from "react"

// Keep the links and buttons usable even if the optional renderer cannot load.
const emptyLayer = () => ({ default: () => <></> })
const Lens = lazy(() => import("../../../vendor/liquid-glass/glass-lens")
  .catch(emptyLayer))
const Layer = lazy(() => import("../../../vendor/liquid-glass/glass-layer").catch(emptyLayer))

const motion = "(prefers-reduced-motion: no-preference) and (forced-colors: none)"
const mobileMotion = motion + " and (max-width: 767px)"

function glassSupport(query: string) {
  const media = () => typeof window !== "undefined" && window.WebGL2RenderingContext ? window.matchMedia?.(query) : undefined
  return {
    subscribe(listener: () => void) {
      const preference = media()
      preference?.addEventListener("change", listener)
      return () => preference?.removeEventListener("change", listener)
    },
    enabled: () => Boolean(media()?.matches),
  }
}

const allScreens = glassSupport(motion)
const smallScreens = glassSupport(mobileMotion)
const serverSnapshot = () => false

export function SelectionLens({ value, mobileOnly = false }: { value: string | null; mobileOnly?: boolean }) {
  const support = mobileOnly ? smallScreens : allScreens
  const enabled = useSyncExternalStore(support.subscribe, support.enabled, serverSnapshot)
  return enabled ? <Suspense fallback={null}><Lens value={value} orientation="horizontal" /></Suspense> : null
}

export function GlassHighlight() {
  return <span aria-hidden data-glass-highlight="" className="glass-highlight absolute inset-0 rounded-full" />
}

export function ActionGlass() {
  const enabled = useSyncExternalStore(allScreens.subscribe, allScreens.enabled, serverSnapshot)
  return enabled ? <Suspense fallback={null}><Layer material="tinted" pull={false} /></Suspense> : null
}
