"use client"

import { QueuedOfflineError } from "@/lib/pwa/outbox"
import { ProtectionBadge } from "@/components/security/ProtectionBadge"

import Link from "next/link"

import { LoadingRows } from "@/components/common/LoadingRows"
import { ActionLabel, RetryLabel } from "@/components/common/ActionFeedback"
import { useEffect, useMemo, useState } from "react"
import { Search, StickyNote } from "lucide-react"
import { createMemo, deleteMemo } from "@/lib/api/memos"
import { isSessionMismatchError } from "@/lib/api/client"
import { useSessionOwner } from "@/lib/auth/use-session-owner"
import { useMemoPages } from "@/lib/memos/use-memo-pages"
import { useConfirmDialog } from "@/components/common/ConfirmDialogProvider"
import { filterQuickMemos, formatMemoTimestamp, groupQuickMemos } from "@/lib/memos/quick-memos"

export default function MemosPage() {
  const { owner, refresh } = useSessionOwner()
  if (owner === undefined) return <LoadingRows label="ログイン状態を確認中…" className="p-4" />
  if (!owner) return <div role="alert" className="space-y-3 p-4">
    <p>ログイン状態を確認できませんでした。</p>
    <button type="button" className="action-secondary" onClick={refresh}><RetryLabel /></button>
  </div>
  return <OwnedMemos key={owner} owner={owner} refresh={refresh} />
}

function OwnedMemos({ owner, refresh }: { owner: string; refresh: () => void }) {
  const confirmDelete = useConfirmDialog()
  const [deleting, setDeleting] = useState(false)
  const [draft, setDraft] = useState("")
  const { query, setQuery, setComposing, memos, loading, adding, more, error: loadError, reload: loadMemos, commitMutation, offline } = useMemoPages(owner, refresh)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [readingId, setReadingId] = useState<string | null>(null)
  const visible = useMemo(() => filterQuickMemos(memos, query), [memos, query])
  const groups = useMemo(() => groupQuickMemos(visible), [visible])
  const reading = visible.find((memo) => memo.id === readingId) ?? null

  async function handleQuickMemoSubmit() {
    const memoText = draft.trim()
    if (!memoText || saving) return

    setSaving(true)
    setSaveError(null)
    try {
      const memo = await createMemo({ memo_text: memoText, mode: "quick" }, owner)
      await commitMutation((items) => [memo, ...items.filter((item) => item.id !== memo.id)])
      setDraft("")
      setReadingId(null)
    } catch (error) {
      if (isSessionMismatchError(error)) return refresh()
      if (error instanceof QueuedOfflineError) {
        setDraft("")
        setReadingId(null)
        await loadMemos()
        return
      }
      console.error("[memos] failed to create quick memo")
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
      await deleteMemo(reading.id, owner)
      await commitMutation((items) => items.filter((item) => item.id !== reading.id))
      setReadingId(null)
    } catch (error) {
      if (isSessionMismatchError(error)) return refresh()
      console.error("[memos] failed to delete quick memo")
      setSaveError("削除できませんでした。ネットワークを確認して、もう一度お試しください。")
    } finally {
      setDeleting(false)
    }
  }

  useEffect(() => {
    const refresh = () => void loadMemos()
    window.addEventListener("renote-outbox-flushed", refresh)
    return () => window.removeEventListener("renote-outbox-flushed", refresh)
  }, [loadMemos])

  return (
    <div className="mx-auto w-full max-w-[720px] px-4 py-6 sm:px-6 sm:py-8">
      {loadError && !more && (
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
            maxLength={4096}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={(event) => { setQuery(event.currentTarget.value); setComposing(false) }}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="メモを検索"
            type="search"
            value={query}
          />
        </label>

        {offline && <p role="status" className="mt-3 text-xs text-text-secondary">オフラインのため、この端末に保存済みのメモと送信待ちのメモだけを表示しています。</p>}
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
            {reading.offline_pending ? <p className="text-xs text-status-pending">送信待ち</p> : <Link className="action-secondary mt-6 mr-2" href={`/memos/${reading.id}`}>詳細を開く</Link>}
            {!reading.protection_enabled && !reading.offline_pending && <button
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
        ) : loadError && !visible.length ? null : visible.length === 0 ? (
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
                          {memo.offline_pending ? "送信待ち" : formatMemoTimestamp(memo.created_at)}
                        </time>
                      </button>}
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        )}
        {!reading && !loading && more && <div className="mt-4">
          {loadError && <p role="alert" className="mb-2 text-sm text-status-failed">{loadError}</p>}
          <button type="button" className="action-secondary w-full" disabled={adding} onClick={more}>
            {adding ? "読み込み中…" : loadError ? "もう一度試す" : "さらに読み込む"}
          </button>
        </div>}
      </section>
    </div>
  )
}
