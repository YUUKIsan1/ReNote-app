"use client"

import { ProtectionBadge } from "@/components/security/ProtectionBadge"

import Link from "next/link"

import { LoadingRows } from "@/components/common/LoadingRows"
import { ActionLabel, RetryLabel } from "@/components/common/ActionFeedback"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Search, StickyNote } from "lucide-react"
import {
  createMemo,
  deleteMemo,
  fetchMemos,
  fetchMemosForOwner,
  type MemoRecord,
} from "@/lib/api/memos"
import { isSessionMismatchError, readFreshBrowserSessionUserId } from "@/lib/api/client"
import {
  canKeepListOnFailure,
  isStillCurrentOwner,
  loadOwnedList,
  runListMutation,
  type SnapshotWriteCheck,
} from "@/lib/pwa/owned-load"
import { useConfirmDialog } from "@/components/common/ConfirmDialogProvider"
import { filterQuickMemos, formatMemoTimestamp, groupQuickMemos } from "@/lib/memos/quick-memos"

export default function MemosPage() {
  const confirmDelete = useConfirmDialog()
  const [memos, setMemos] = useState<MemoRecord[]>([])
  const [deleting, setDeleting] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [draft, setDraft] = useState("")
  const [query, setQuery] = useState("")
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [readingId, setReadingId] = useState<string | null>(null)
  const visible = useMemo(() => filterQuickMemos(memos, query), [memos, query])
  const groups = useMemo(() => groupQuickMemos(visible), [visible])
  const reading = visible.find((memo) => memo.id === readingId) ?? null

  // The displayed list's provenance: which owner it belongs to and which
  // state version it is. An applied load or mutation bumps the version so
  // any request started earlier is discarded on arrival.
  const listStateRef = useRef({ owner: null as string | null, version: 0 })
  // Mirror of `memos` that handlers can read synchronously — closures from
  // older renders would otherwise mutate a stale array (e.g. a create
  // landing after a delete could resurrect the deleted row).
  const memosRef = useRef<MemoRecord[]>([])
  const mountedRef = useRef(true)

  const applyList = useCallback((next: MemoRecord[]) => {
    memosRef.current = next
    setMemos(next)
  }, [])

  // Identity + generation check run after every async IndexedDB wait,
  // right before anything is displayed.
  const stillCurrent = useCallback(
    (owner: string | null, generation: number): Promise<boolean> => {
      const check: SnapshotWriteCheck = {
        readOwner: readFreshBrowserSessionUserId,
        isCurrent: () =>
          mountedRef.current && listStateRef.current.version === generation,
      }
      return isStillCurrentOwner(owner, check)
    },
    [],
  )

  // Apply a mutation to the in-memory list immediately (after the owner
  // check). Offline view snapshots are paused (), so `persist` is a
  // no-op that just returns the in-memory result — the unsent outbox is
  // untouched and still retries on its own.
  const commitMutation = useCallback(
    (mutate: (items: MemoRecord[]) => MemoRecord[]) => {
      const state = listStateRef.current
      state.version += 1
      const generation = state.version
      const owner = state.owner
      return runListMutation(mutate, {
        owner,
        readOwner: readFreshBrowserSessionUserId,
        isCurrent: () =>
          mountedRef.current && listStateRef.current.version === generation,
        readMemory: () => memosRef.current,
        apply: applyList,
        persist: (_persistOwner, _diff, seed) => Promise.resolve(seed),
      })
    },
    [applyList],
  )

  async function handleQuickMemoSubmit() {
    const memoText = draft.trim()
    if (!memoText || saving) return

    setSaving(true)
    setSaveError(null)
    try {
      const memo = await createMemo({ memo_text: memoText, mode: "quick" })
      await commitMutation((items) => [memo, ...items.filter((item) => item.id !== memo.id)])
      setDraft("")
      setReadingId(null)
    } catch (error) {
      console.error("[memos] failed to create quick memo", error)
      setSaveError("メモを保存できませんでした。少し時間を置いて再度お試しください。")
    } finally {
      setSaving(false)
    }
  }

  async function handleDeleteReading() {
    if (!reading || deleting) return
    const confirmed = await confirmDelete({
      title: "このメモを削除しますか？",
      description: "このメモだけを消します。タスクやプロジェクトは変わりません。",
      confirmLabel: "削除する",
    })
    if (!confirmed) return

    setDeleting(true)
    setSaveError(null)
    try {
      await deleteMemo(reading.id)
      await commitMutation((items) => items.filter((item) => item.id !== reading.id))
      setReadingId(null)
    } catch (error) {
      console.error("[memos] failed to delete quick memo", error)
      setSaveError("削除できませんでした。ネットワークを確認して、もう一度お試しください。")
    } finally {
      setDeleting(false)
    }
  }

  const applyLoadFailure = useCallback(
    (owner: string | null) => {
      if (!mountedRef.current) return
      // Offline view snapshots are paused (): there is no local copy to
      // fall back to, so the displayed list is kept only when it provably
      // belongs to this same owner. An account switch or sign-out clears it
      // so the previous user's rows are never shown under a new session.
      const state = listStateRef.current
      // A load outcome supersedes every in-flight apply: bump the version
      // so a mutation whose owner check resolved before a switch cannot
      // resurrect the old rows after the new owner's clear below.
      state.version += 1
      if (!canKeepListOnFailure(state.owner, owner)) {
        applyList([])
        setReadingId(null)
      }
      state.owner = owner
      setLoadError("オフラインまたは通信エラーのため読み込めません。オンラインでメモを確認できます")
    },
    [applyList],
  )

  const loadMemos = useCallback(() => {
    const startVersion = listStateRef.current.version
    setLoading(true)
    setLoadError(null)
    return loadOwnedList(startVersion, {
      readOwner: readFreshBrowserSessionUserId,
      fetchForOwner: (owner) => fetchMemosForOwner(owner),
      fetchDefault: () => fetchMemos(),
      isCurrent: (version) => listStateRef.current.version === version,
      isOffline: () => navigator.onLine === false,
    })
      .then(async (result) => {
        if (result.status === "stale") return
        if (result.status === "offline") {
          return applyLoadFailure(result.owner)
        }
        if (result.status === "failed") {
          if (!isSessionMismatchError(result.error)) {
            console.error("[memos] failed to load", result.error)
          }
          return applyLoadFailure(result.owner)
        }
        const state = listStateRef.current
        state.owner = result.owner
        state.version += 1
        const generation = state.version
        const owner = result.owner
        if (!owner) {
          applyList(result.items)
          setLoadError(null)
          return
        }
        const now = await readFreshBrowserSessionUserId()
        if (now !== owner) return
        if (!(await stillCurrent(owner, generation))) return
        applyList(result.items)
        setLoadError(null)
      })
      .finally(() => {
        setLoading(false)
      })
  }, [applyList, applyLoadFailure, stillCurrent])

  useEffect(() => {
    mountedRef.current = true
    let cancelled = false
    void Promise.resolve().then(() => {
      if (!cancelled) void loadMemos()
    })
    return () => {
      cancelled = true
      mountedRef.current = false
    }
  }, [loadMemos])

  return (
    <div className="mx-auto w-full max-w-[720px] px-4 py-6 sm:px-6 sm:py-8">
      {loadError && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-md border border-status-failed/30 bg-status-failed/10 p-3 text-sm text-status-failed">
          <p>{loadError}</p>
          <button
            className="action-secondary"
            onClick={() => void loadMemos()}
            type="button"
          >
            <RetryLabel />
          </button>
        </div>
      )}
      <section className="rounded-xl border border-border-default bg-card p-5 shadow-sm sm:p-6">
        <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-text-muted">メモ</p>
        <h1 className="mt-2 text-2xl font-semibold text-text-primary">クイックメモ</h1>
        <p className="mt-2 text-sm leading-6 text-text-secondary">書く・検索する・読み返すだけです。</p>
        <textarea
          aria-label="クイックメモの入力"
          className="mt-6 min-h-40 w-full resize-y rounded-lg border border-border-default bg-primary p-4 text-sm leading-7 text-text-primary outline-none placeholder:text-text-muted focus:border-brand/60 focus:ring-2 focus:ring-brand/20"
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
              event.preventDefault()
              void handleQuickMemoSubmit()
            }
          }}
          placeholder="気づき、アイデア、今日やること…"
          value={draft}
        />
        {saveError && (
          <p className="mt-3 text-sm text-status-failed" role="alert">
            {saveError}
          </p>
        )}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <span className="text-xs text-text-muted">⌘/Ctrl + Enter で保存</span>
          <button
            aria-busy={saving}
            className="action-primary"
            disabled={!draft.trim() || saving}
            onClick={() => void handleQuickMemoSubmit()}
            type="button"
          >
            <ActionLabel busy={saving} pendingText="保存中…">保存する</ActionLabel>
          </button>
        </div>
      </section>

      <section className="mt-5 rounded-xl border border-border-default bg-card p-5 shadow-sm sm:p-6">
        <label className="relative block">
          <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-muted" />
          <input
            className="h-11 w-full rounded-lg border border-border-default bg-primary pl-9 pr-3 md:h-10 text-sm text-text-primary outline-none placeholder:text-text-muted focus:border-brand/60"
            onChange={(event) => setQuery(event.target.value)}
            placeholder="メモを検索"
            type="search"
            value={query}
          />
        </label>

        {loading ? (
          <LoadingRows label="メモを読み込み中…" className="mt-6" />
        ) : reading ? (
          <article className="mt-5">
            <button
              className="action-secondary"
              onClick={() => setReadingId(null)}
              type="button"
            >
              一覧へ戻る
            </button>
            <p className="mt-4 whitespace-pre-wrap text-sm leading-7 text-text-primary">{reading.memo_text}</p>
            <time className="mt-4 block text-xs tabular-nums text-text-muted">
              {formatMemoTimestamp(reading.created_at)}
            </time>
            <Link className="action-secondary mt-6 mr-2" href={`/memos/${reading.id}`}>詳細を開く</Link>
            {!reading.protection_enabled && <button
              aria-busy={deleting}
              className="action-danger mt-6"
              disabled={deleting}
              onClick={() => void handleDeleteReading()}
              type="button"
            >
              <ActionLabel busy={deleting} pendingText="削除中…">このメモを削除</ActionLabel>
            </button>}
            {saveError && (
              <p className="mt-3 text-sm text-status-failed" role="alert">
                {saveError}
              </p>
            )}
          </article>
        ) : visible.length === 0 ? (
          <div className="mt-8 text-center">
            <StickyNote className="mx-auto h-6 w-6 text-text-muted" />
            <p className="mt-3 text-sm text-text-muted">
              {query.trim() ? "一致するメモはありません。" : "まだメモはありません。"}
            </p>
          </div>
        ) : (
          <div className="mt-4 space-y-4">
            {groups.map((group) => (
              <section key={group.label}>
                <p className="text-xs font-semibold text-text-muted">{group.label}</p>
                <ul className="mt-1 divide-y divide-border-default">
                  {group.memos.map((memo) => (
                    <li key={memo.id}>
                      {memo.protection_enabled ? <Link className="flex min-h-14 items-center gap-2 text-sm" href={`/memos/${memo.id}`}>
                        <ProtectionBadge />
                        <span className="truncate">{memo.memo_text}</span>
                      </Link> :
                      <button
                        className="flex min-h-14 w-full items-start gap-3 py-3 text-left outline-none hover:text-brand focus-visible:ring-2 focus-visible:ring-brand/40"
                        onClick={() => setReadingId(memo.id)}
                        type="button"
                      >
                        <span className="min-w-0 flex-1">
                          <span className="line-clamp-2 text-sm leading-6 text-text-primary">{memo.memo_text}</span>
                        </span>
                        <time className="shrink-0 text-[11px] tabular-nums text-text-muted">
                          {formatMemoTimestamp(memo.created_at)}
                        </time>
                      </button>}
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        )}
      </section>
    </div>
  )
}
