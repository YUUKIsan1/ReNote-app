"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { ApiException, isSessionMismatchError, readFreshBrowserSessionUserId } from "@/lib/api/client"
import { invalidateSessionOwner } from "@/lib/auth/use-session-owner"
import { invalidateMemos, subscribeMemoInvalidations, watchMemoInvalidations } from "./memo-invalidation"
import { createMemo, deleteMemo, fetchQuickMemoPage, type MemoRecord } from "@/lib/api/memos"

type MemoList = {
  owner: string | null
  query: string
  items: MemoRecord[]
  cursor: string | null
  offline: boolean
}

const empty: MemoList = { owner: null, query: "", items: [], cursor: null, offline: false }

export function useMemoPages(owner: string) {
  const [search, setSearch] = useState("")
  const [composing, setComposing] = useState(false)
  const query = search.trim()
  const [list, setList] = useState(empty)
  const [loading, setLoading] = useState(true)
  const [adding, setAdding] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const inFlight = useRef<AbortController | null>(null)
  const seen = useRef(new Set<string>())
  const latestRead = useRef<(() => Promise<void>) | null>(null)

  const invalidated = useRef(new Set<string>())

  useEffect(() => subscribeMemoInvalidations(owner, changed => {
    const ids = new Set(changed)
    if (inFlight.current) for (const id of ids) invalidated.current.add(id)
    setList(old => old.owner === owner ? {
      ...old, items: old.items.filter(item => !ids.has(item.id) || item.protection_enabled || item.locked),
    } : old)
  }), [owner])

  const verifyOwner = useCallback(async (error?: unknown) => {
    if (!isSessionMismatchError(error) && await readFreshBrowserSessionUserId().catch(() => null) === owner) return true
    invalidateSessionOwner(owner)
    return false
  }, [owner])

  const read = useCallback(async (previous?: MemoList) => {
    if (previous && (inFlight.current || !previous.cursor || previous.query !== query)) return
    inFlight.current?.abort()
    const request = new AbortController()
    const { signal } = request
    inFlight.current = request
    const blocked = new Set<string>()
    invalidated.current = blocked
    setLoading(!previous)
    setAdding(Boolean(previous))
    setError(null)
    try {
      if (!await verifyOwner() || signal.aborted) return
      const page = await fetchQuickMemoPage(owner, query, previous?.cursor ?? null, signal)
      if (signal.aborted) return
      const cursor = page.next_cursor ?? null
      if (cursor !== null && (typeof cursor !== "string" || !cursor || (previous && seen.current.has(cursor)))) {
        throw new Error("Invalid memo cursor")
      }
      if (!await verifyOwner() || signal.aborted) return
      if (typeof indexedDB === "undefined") {
        invalidateMemos(owner, page.memos.filter(m => m.protection_enabled || m.locked).map(m => m.id))
      }
      if (!previous) seen.current.clear()
      if (cursor) seen.current.add(cursor)
      // Merge into the live list, never the pre-request snapshot of earlier pages.
      setList(old => {
        const items = new Map(previous ? old.items.map(item => [item.id, item]) : [])
        for (const item of page.memos) {
          if (!blocked.has(item.id) || item.protection_enabled || item.locked) items.set(item.id, item)
        }
        return { owner, query, items: [...items.values()], cursor, offline: Boolean(page.offline) }
      })
    } catch (reason) {
      if (signal.aborted) return
      if (!await verifyOwner(reason) || signal.aborted) return
      if (reason instanceof ApiException && reason.error.code === "memo_cache_unavailable") {
        setList(empty)
        setError(reason.message)
        return
      }
      const denied = reason instanceof ApiException && [401, 403, 404].includes(reason.status)
      setList(old => !denied && old.query === query ? old : empty)
      setError(previous ? "追加のメモを読み込めませんでした。" : "メモを読み込めませんでした。接続を確認してください。")
    } finally {
      if (inFlight.current === request) {
        inFlight.current = null
        setLoading(false)
        setAdding(false)
      }
    }
  }, [query, owner, verifyOwner])

  useEffect(() => {
    if (composing) return
    latestRead.current = read
    const timer = window.setTimeout(() => void read(), query ? 220 : 0)
    return () => {
      latestRead.current = null
      window.clearTimeout(timer)
      inFlight.current?.abort()
      inFlight.current = null
    }
  }, [query, read, composing])

  // Preserve the cursor when editing an already loaded page. If a request
  // overlapped the mutation, replace it with a fresh read instead of reviving a deletion.
  const commitMutation = (change: (items: MemoRecord[]) => MemoRecord[]) => {
    setList(old => old.owner === owner ? { ...old, items: change(old.items) } : old)
    if (!list.owner || inFlight.current) void latestRead.current?.()
  }

  const saveQuickMemo = async (text: string, projectId?: string) => {
    const changes = watchMemoInvalidations(owner)
    try {
      const memo = await createMemo({ memo_text: text, mode: "quick", ...(projectId ? { project_id: projectId } : {}) }, owner)
      if (!await verifyOwner()) return
      if (!memo || changes.stale(memo)) {
        // Acknowledge the submitted input without waiting for another read.
        void latestRead.current?.()
        return
      }
      commitMutation(items => [memo, ...items.filter(item => item.id !== memo.id)])
    } finally {
      changes.close()
    }
  }

  const removeMemo = async (id: string) => {
    await deleteMemo(id, owner)
    if (await verifyOwner()) commitMutation(items => items.filter(item => item.id !== id))
  }

  // A delayed outbox notification may finish after the user changed search or closed the dialog.
  const reload = useCallback(() => latestRead.current?.(), [])
  const current = list.query === query
  const more = current && list.cursor ? () => void read(list) : undefined
  return {
    memos: current ? list.items : [], offline: current && list.offline,
    loading: loading || (!current && !error), adding, error, more,
    reload, saveQuickMemo, removeMemo, verifyOwner, query: search, setQuery: setSearch, setComposing,
  }
}
