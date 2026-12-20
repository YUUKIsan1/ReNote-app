"use client"

import { useSyncExternalStore } from "react"

const STORAGE_KEY = "renote:google-calendar-visible"
const CHANGE_EVENT = "renote-google-calendar-visibility-changed"
let fallbackVisibility = true

export function googleCalendarVisibilityFromValue(value: string | null): boolean {
  return value !== "false"
}

function currentVisibility(): boolean {
  try {
    return googleCalendarVisibilityFromValue(window.localStorage.getItem(STORAGE_KEY))
  } catch {
    return fallbackVisibility
  }
}

function subscribe(onStoreChange: () => void) {
  window.addEventListener("storage", onStoreChange)
  window.addEventListener(CHANGE_EVENT, onStoreChange)
  return () => {
    window.removeEventListener("storage", onStoreChange)
    window.removeEventListener(CHANGE_EVENT, onStoreChange)
  }
}

export function setGoogleCalendarVisibility(visible: boolean) {
  fallbackVisibility = visible
  try {
    window.localStorage.setItem(STORAGE_KEY, String(visible))
  } catch {
    // Keep the in-memory selection when browser storage is unavailable.
  }
  window.dispatchEvent(new Event(CHANGE_EVENT))
}

export function useGoogleCalendarVisibility(): boolean {
  return useSyncExternalStore(subscribe, currentVisibility, () => true)
}
