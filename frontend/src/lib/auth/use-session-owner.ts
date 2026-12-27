"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { browserSessionStorageKey, readFreshBrowserSessionUserId } from "@/lib/api/client"
import { createSupabaseBrowserClient } from "@/lib/supabase/client"

// A mismatch in a foreground editor must also invalidate the page behind it.
const listeners = new Set<{ owner: string; recheck: () => void }>()

export function invalidateSessionOwner(owner: string) {
  for (const listener of listeners) if (listener.owner === owner) listener.recheck()
}

// Key the entire editor by this owner. Reads and writes still verify the live
// session because cross-tab notifications can arrive after a request starts.
export function useSessionOwner() {
  const [owner, setOwner] = useState<string | null>()
  const version = useRef(0)
  const invalidate = useCallback(() => ++version.current, [])
  const refresh = useCallback(async () => {
    const attempt = invalidate()
    const id = await readFreshBrowserSessionUserId().catch(() => null)
    if (version.current === attempt) setOwner(id)
  }, [invalidate])

  useEffect(() => {
    if (owner === undefined) return
    // A newly opened editor may see a newer account before any auth event.
    for (const listener of listeners) if (listener.owner !== owner) listener.recheck()
    if (!owner) return
    const listener = {
      owner,
      recheck() {
        setOwner(undefined)
        void refresh()
      },
    }
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }, [owner, refresh])

  useEffect(() => {
    const { auth } = createSupabaseBrowserClient()
    const storageKey = browserSessionStorageKey()
    const { data } = auth.onAuthStateChange((_event, session) => {
      invalidate()
      setOwner(session?.user.id ?? null)
    })
    const storage = (event: StorageEvent) => {
      if (event.key === null || event.key === storageKey) void refresh()
    }
    void refresh()
    window.addEventListener("storage", storage)
    window.addEventListener("pageshow", refresh)
    window.addEventListener("focus", refresh)
    return () => {
      invalidate()
      data.subscription.unsubscribe()
      window.removeEventListener("storage", storage)
      window.removeEventListener("pageshow", refresh)
      window.removeEventListener("focus", refresh)
    }
  }, [refresh, invalidate])

  return { owner, refresh }
}
