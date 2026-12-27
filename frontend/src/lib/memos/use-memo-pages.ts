"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { ApiException, isSessionMismatchError, readFreshBrowserSessionUserId } from "@/lib/api/client"
import { fetchQuickMemoPage, type MemoRecord } from "@/lib/api/memos"
import { createSupabaseBrowserClient } from "@/lib/supabase/client"

type MemoList = {
  owner: string | null
  query: string
  items: MemoRecord[]
  cursor: string | null
  offline: boolean
}

const empty: MemoList = { owner: null, query: "", items: [], cursor: null, offline: false }

export function useMemoPages(expectedOwner?: string) {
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

  const read = useCallback(async (previous?: MemoList) => {
    if (previous && (inFlight.current || !previous.cursor || previous.query !== query)) return
    inFlight.current?.abort()
    const request = new AbortController()
    const { signal } = request
    inFlight.current = request
    setLoading(!previous)
    setAdding(Boolean(previous))
    setError(null)
    let owner: string | null = null
    try {
      owner = await readFreshBrowserSessionUserId()
      if (signal.aborted) return
      if (!owner || (expectedOwner && expectedOwner !== owner) || (previous && previous.owner !== owner)) {
        setList(empty)
        setError("ログイン状態を確認できませんでした。")
        return
      }
      const page = await fetchQuickMemoPage(owner, query, previous?.cursor ?? null, signal)
      if (signal.aborted) return
      const cursor = page.next_cursor ?? null
      if (cursor !== null && (typeof cursor !== "string" || !cursor || (previous && seen.current.has(cursor)))) {
        throw new Error("Invalid memo cursor")
      }
      const currentOwner = await readFreshBrowserSessionUserId()
      if (signal.aborted) return
      if (currentOwner !== owner) {
        setList(empty)
        setError("アカウントが変わりました。メモを再読み込みしてください。")
        return
      }
      const items = new Map(previous?.items.map(item => [item.id, item]))
      for (const item of page.memos) items.set(item.id, item)
      if (!previous) seen.current.clear()
      if (cursor) seen.current.add(cursor)
      setList({ owner, query, items: [...items.values()], cursor, offline: Boolean(page.offline) })
    } catch (reason) {
      if (signal.aborted) return
      const currentOwner = await readFreshBrowserSessionUserId()
      if (signal.aborted) return
      const denied = isSessionMismatchError(reason) || (reason instanceof ApiException && [401, 403, 404].includes(reason.status))
      setList(old => !denied && owner && currentOwner === owner && old.owner === owner && old.query === query ? old : empty)
      setError(previous ? "追加のメモを読み込めませんでした。" : "メモを読み込めませんでした。接続を確認してください。")
    } finally {
      if (inFlight.current === request) {
        inFlight.current = null
        setLoading(false)
        setAdding(false)
      }
    }
  }, [query, expectedOwner])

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

  useEffect(() => {
    const { data } = createSupabaseBrowserClient().auth.onAuthStateChange((_event, session) => {
      if (list.owner && session?.user.id !== list.owner) {
        inFlight.current?.abort()
        setList(empty)
      }
    })
    return () => data.subscription.unsubscribe()
  }, [list.owner])

  // Preserve the cursor when editing an already loaded page. If a request
  // overlapped the mutation, replace it with a fresh read instead of reviving a deletion.
  const commitMutation = async (change: (items: MemoRecord[]) => MemoRecord[]) => {
    const owner = await readFreshBrowserSessionUserId()
    if (!owner || (list.owner && owner !== list.owner)) return
    setList(old => old.owner === owner ? { ...old, items: change(old.items) } : old)
    if (!list.owner || inFlight.current) void latestRead.current?.()
  }

  // A delayed outbox notification may finish after the user changed search or closed the dialog.
  const reload = useCallback(() => latestRead.current?.(), [])
  const current = list.query === query
  const more = current && list.cursor ? () => void read(list) : undefined
  return {
    memos: current ? list.items : [], owner: list.owner, offline: current && list.offline,
    loading: loading || (!current && !error), adding, error, more,
    reload, commitMutation, query: search, setQuery: setSearch, setComposing,
  }
}
