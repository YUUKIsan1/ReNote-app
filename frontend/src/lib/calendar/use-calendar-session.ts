"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { apiFetchForOwner, ApiException, browserSessionStorageKey, isSessionMismatchError, readFreshBrowserSessionUserId, SESSION_MISMATCH_CODE } from "@/lib/api/client"
import { createSupabaseBrowserClient } from "@/lib/supabase/client"

export function useCalendarSession() {
  const [owner, setOwner] = useState<string | null>()
  const version = useRef(0)
  const invalidate = useCallback(() => ++version.current, [])
  const refresh = useCallback(async () => {
    const attempt = invalidate()
    const id = await readFreshBrowserSessionUserId().catch(() => null)
    if (version.current === attempt) setOwner(id)
  }, [invalidate])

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

  // The auth event may arrive after a response. Check the live session on both
  // sides of the request, including counts that bypass the offline view cache.
  const request = useCallback(async function request<T>(path: string, init?: RequestInit): Promise<T> {
    if (!owner) throw new Error("ログイン状態を確認してください")
    try {
      const result = await apiFetchForOwner<T>(path, owner, init)
      init?.signal?.throwIfAborted()
      if (await readFreshBrowserSessionUserId() !== owner) {
        throw new ApiException(0, { code: SESSION_MISMATCH_CODE, message: "アカウントが変わりました" })
      }
      return result
    } catch (error) {
      if (isSessionMismatchError(error)) void refresh()
      throw error
    }
  }, [owner, refresh])
  return { owner, request, refresh }
}
