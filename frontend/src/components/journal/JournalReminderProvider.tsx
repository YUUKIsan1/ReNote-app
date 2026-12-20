"use client"

import { createContext, useContext, useEffect, useState, type ReactNode } from "react"
import {
  fetchJournalReminderPreference,
  updateJournalReminderPreference,
  type JournalReminderPreference,
} from "@/lib/api/journal-reminder-preferences"

export type { JournalReminderPreference }

const LEGACY_REMINDER_STORAGE_KEY = "renote:journal-reminder"

const DEFAULT_REMINDER: JournalReminderPreference = {
  enabled: false,
  time: "21:00",
}

function legacyStorageKey(userId: string) {
  return `${LEGACY_REMINDER_STORAGE_KEY}:${userId}`
}

function legacyPreferenceFor(userId: string): JournalReminderPreference | null {
  try {
    const rawValue = window.localStorage.getItem(legacyStorageKey(userId))
    if (!rawValue) return null

    const value = JSON.parse(rawValue) as Partial<JournalReminderPreference>
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value.time ?? "")) return null
    return { enabled: value.enabled === true, time: value.time! }
  } catch {
    return null
  }
}

function clearLegacyPreference(userId: string) {
  try {
    window.localStorage.removeItem(legacyStorageKey(userId))
  } catch {
    // Ignore quota / private-mode failures; server preference remains source of truth.
  }
}

function useJournalReminderState(active: boolean, userId: string | null) {
  const [preference, setPreference] = useState<JournalReminderPreference>(DEFAULT_REMINDER)
  const [loadedUserId, setLoadedUserId] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    if (!active || !userId) {
      const timer = window.setTimeout(() => {
        setPreference(DEFAULT_REMINDER)
        setLoadedUserId(userId)
      }, 0)
      return () => window.clearTimeout(timer)
    }

    fetchJournalReminderPreference()
      .then(async (nextPreference) => {
        const legacyPreference = legacyPreferenceFor(userId)
        const migratedPreference =
          !nextPreference.enabled && legacyPreference?.enabled
            ? await updateJournalReminderPreference(legacyPreference)
            : nextPreference
        // Always clear after a successful server read so a later disable is not overwritten.
        if (legacyPreference) clearLegacyPreference(userId)
        if (!cancelled) {
          setPreference(migratedPreference)
          setMessage(null)
        }
      })
      .catch(() => {
        if (!cancelled) setMessage("リマインド設定を読み込めませんでした。")
      })
      .finally(() => {
        if (!cancelled) setLoadedUserId(userId)
      })

    return () => {
      cancelled = true
    }
  }, [active, userId])

  function save(nextPreference: JournalReminderPreference) {
    if (!userId || loadedUserId !== userId) return
    const previousPreference = preference
    setPreference(nextPreference)
    setMessage(null)
    void updateJournalReminderPreference(nextPreference)
      .then(setPreference)
      .catch(() => {
        setPreference(previousPreference)
        setMessage("リマインド設定を保存できませんでした。")
      })
  }

  function toggle() {
    save({ ...preference, enabled: !preference.enabled })
  }

  function setTime(time: string) {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return
    save({ ...preference, time })
  }

  return { preference, message, toggle, setTime }
}

type JournalReminderContextValue = ReturnType<typeof useJournalReminderState>

const JournalReminderContext = createContext<JournalReminderContextValue | null>(null)

export function JournalReminderProvider({
  children,
  active = true,
  userId,
}: {
  children: ReactNode
  active?: boolean
  userId: string | null
}) {
  const value = useJournalReminderState(active, userId)
  return <JournalReminderContext.Provider value={value}>{children}</JournalReminderContext.Provider>
}

export function useJournalReminder() {
  const context = useContext(JournalReminderContext)
  if (!context) throw new Error("useJournalReminder must be used within JournalReminderProvider")
  return context
}
