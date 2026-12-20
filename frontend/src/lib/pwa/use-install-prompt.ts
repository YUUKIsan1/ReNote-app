"use client"

import { useCallback, useEffect, useState, useSyncExternalStore } from "react"

type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>
}

export type InstallPromptMode =
  | "installed"
  | "prompt"
  | "ios-guide"
  | "in-app-browser"
  | "unsupported"

let deferredPrompt: BeforeInstallPromptEvent | null = null
const listeners = new Set<() => void>()

function emit() {
  listeners.forEach((listener) => listener())
}

// Captured at module load: beforeinstallprompt often fires before React
// mounts. Imported by PwaProvider so the listener registers at app startup,
// not only when a settings-route chunk happens to load.
if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault()
    deferredPrompt = event as BeforeInstallPromptEvent
    emit()
  })
  window.addEventListener("appinstalled", () => {
    deferredPrompt = null
    emit()
  })
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function isInAppBrowser(): boolean {
  if (typeof navigator === "undefined") return false
  return /Line\/|Instagram|FBAN|FBAV/i.test(navigator.userAgent)
}

export function isIOS(): boolean {
  if (typeof navigator === "undefined") return false
  return (
    /iP(hone|ad|od)/.test(navigator.userAgent) ||
    // iPadOS reports as MacIntel with touch
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  )
}

export function isStandalone(): boolean {
  if (typeof window === "undefined") return false
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    (navigator as { standalone?: boolean }).standalone === true
  )
}

export function useInstallPrompt(): {
  mode: InstallPromptMode
  promptInstall: () => Promise<"accepted" | "dismissed" | null>
} {
  const [, setVersion] = useState(0)
  useEffect(
    () =>
      subscribe(() => {
        setVersion((v) => v + 1)
      }),
    [],
  )

  // UA-dependant mode must match between SSR HTML and the first client
  // render; report "unsupported" until hydration, then the real mode.
  const mounted = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  )

  // Re-evaluate display-mode when the OS/browser installs or opens the app.
  const standalone = useSyncExternalStore(
    (onChange) => {
      if (typeof window === "undefined") return () => {}
      const media = window.matchMedia("(display-mode: standalone)")
      media.addEventListener("change", onChange)
      return () => media.removeEventListener("change", onChange)
    },
    () => isStandalone(),
    () => false,
  )

  const mode: InstallPromptMode = !mounted
    ? "unsupported"
    : standalone
    ? "installed"
    : isInAppBrowser()
      ? "in-app-browser"
      : deferredPrompt !== null
        ? "prompt"
        : isIOS()
          ? "ios-guide"
          : "unsupported"

  const promptInstall = useCallback(async () => {
    const promptEvent = deferredPrompt
    if (!promptEvent) return null
    deferredPrompt = null
    emit()
    await promptEvent.prompt()
    const { outcome } = await promptEvent.userChoice
    return outcome
  }, [])

  return { mode, promptInstall }
}
