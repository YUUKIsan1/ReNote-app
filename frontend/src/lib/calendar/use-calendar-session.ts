"use client"

import { useCallback } from "react"
import { apiFetchForOwner, ApiException, isSessionMismatchError, readFreshBrowserSessionUserId, SESSION_MISMATCH_CODE } from "@/lib/api/client"
import { useSessionOwner } from "@/lib/auth/use-session-owner"

export function useCalendarSession() {
  const { owner, refresh } = useSessionOwner()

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
