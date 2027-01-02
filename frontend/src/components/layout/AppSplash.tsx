"use client"

import { usePathname } from "next/navigation"
import { useEffect, useLayoutEffect, useState } from "react"
import { isMascotEnabled } from "@/lib/launch-flags"
import {
  APP_SPLASH_FADE_MS,
  appSplashHoldMs,
  markAppSplashShown,
  shouldSkipAppSplash,
} from "@/lib/splash"

// Keep server-rendered reviews readable even if hydration never completes.
export function StartupSplash() {
  const pathname = usePathname()
  const skip = pathname === "/" || pathname.startsWith("/s/")
  const [skippedAtStartup] = useState(skip)
  return skippedAtStartup || skip ? null : <AppSplash />
}

export function AppSplash() {
  const [open, setOpen] = useState(true)
  const [exiting, setExiting] = useState(false)

  useLayoutEffect(() => {
    if (
      document.documentElement.dataset.splashSkip === "1" ||
      shouldSkipAppSplash(window.sessionStorage)
    ) {
      const frame = window.requestAnimationFrame(() => setOpen(false))
      return () => window.cancelAnimationFrame(frame)
    }

    markAppSplashShown(window.sessionStorage)
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches
    const hold = window.setTimeout(() => setExiting(true), appSplashHoldMs(reducedMotion))
    return () => window.clearTimeout(hold)
  }, [])

  useEffect(() => {
    if (!exiting) return
    const fade = window.setTimeout(() => setOpen(false), APP_SPLASH_FADE_MS)
    return () => window.clearTimeout(fade)
  }, [exiting])

  if (!open) return null
  const mascotEnabled = isMascotEnabled()

  return (
    <div
      aria-busy="true"
      aria-live="polite"
      className={`app-splash fixed inset-0 z-[300] flex flex-col bg-primary text-text-primary ${
        exiting ? "app-splash-exit" : ""
      }`}
      role="status"
    >
      <span className="sr-only">読み込み中</span>
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-6 pt-[max(2.5rem,env(safe-area-inset-top))]">
        {mascotEnabled && (
          // eslint-disable-next-line @next/next/no-img-element -- splash hero is a static public asset
          <img
            alt=""
            className="h-auto w-full max-w-[22rem] object-contain"
            src="/brand/splash-hero.png"
          />
        )}
        <p className={`text-[2.5rem] font-semibold tracking-tight text-text-primary ${mascotEnabled ? "-mt-4" : ""}`}>
          Re<span className="text-brand">N</span>ote
        </p>
        <p className="mt-3 text-sm text-text-secondary">思考を、次の行動へ。</p>
      </div>
      <div className="flex flex-col items-center gap-4 px-6 pb-[max(2.5rem,env(safe-area-inset-bottom))]">
        <div
          aria-hidden
          className="h-[3px] w-32 overflow-hidden rounded-full bg-border-default"
        >
          <span className="app-splash-progress-fill block h-full rounded-full bg-brand" />
        </div>
        <p className="text-[10px] font-medium uppercase tracking-[0.22em] text-text-muted">
          YOUR IDEAS. IN ACTION.
        </p>
      </div>
    </div>
  )
}
