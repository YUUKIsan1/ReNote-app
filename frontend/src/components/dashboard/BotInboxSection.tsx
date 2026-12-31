"use client"

import { useCurrentUsageDay } from "@/components/common/DailyLimitNotice"
import { tokyoDay } from "../../../../shared/task-line.ts"
import { DraftCheckBadge } from "@/components/bot/DraftCheckBadge"
import { correctionNote } from "../../../../shared/draft-quality.ts"
import { REFERENCE_EDIT_MESSAGE, stripReferenceLines } from "../../../../shared/bot-references.ts"
import { ActionLabel } from "@/components/common/ActionFeedback"
import Link from "next/link"
import { useCallback, useEffect, useId, useRef, useState } from "react"
import { CircleAlert, CircleCheck, Inbox, X } from "lucide-react"
import { ApiException, apiFetchForOwner, readBrowserSessionUserId } from "@/lib/api/client"
import {
  acceptedBody, appendRedoNote, REDO_SHORTCUTS, inboxArrivalLabel, inboxView, redoBody, reviewErrorMessage, reviewNoteLength,
  reviewNoteValid, reviewResultMessage, REVIEW_NOTE_MAX_CHARS, INBOX_VISIBLE, UNDO_MS,
  type BotInbox, type BotInboxItem, type BotReviewResponse,
} from "@/lib/bot/inbox"
import { SectionHeading } from "@/components/dashboard/SectionHeading"

type Toast = { text: string; failed?: boolean } | { review: BotReviewResponse["review"]; day?: string; failed?: false } | null
type PendingAcceptance = { timer: ReturnType<typeof setTimeout>; send: () => Promise<BotReviewResponse> }

const latestInbox = (owner: string) => apiFetchForOwner<BotInbox>("/api/v1/bot/inbox", owner, { method: "GET", cache: "no-store" })

function errorCode(error: unknown): string | undefined {
  return error instanceof ApiException ? error.error?.code : undefined
}

/**
 * Home 「朝の受け取り」. Mounted only when NEXT_PUBLIC_BOT_INBOX_ENABLED is exactly "true".
 * Initial load failures/404 stay hidden. Pagination errors preserve cards and the retry action.
 * OK waits five seconds for per-item undo, or flushes on leave with owner-checked keepalive.
 */
export function BotInboxSection({ initial, now }: { initial?: BotInbox; now?: number } = {}) {
  const [owner, setOwner] = useState<string | null>(null)
  const [inbox, setInbox] = useState<BotInbox | null>(initial ?? null)
  const [hidden, setHidden] = useState<Set<string>>(() => new Set())
  const [toast, setToast] = useState<Toast>(null)
  const showLimit = useCurrentUsageDay(toast && "day" in toast ? toast.day : undefined)
  const [redoId, setRedoId] = useState<string | null>(null)
  const [stale, setStale] = useState(false)
  const redoFor = !stale && inbox?.items.find(item => item.id === redoId)
  const pending = useRef(new Map<string, PendingAcceptance>())
  const mounted = useRef(false)
  const paging = useRef(false)
  const [waitingIds, setWaiting] = useState<string[]>([])
  const [visibleLimit, setVisibleLimit] = useState(INBOX_VISIBLE)
  const [loadingMore, setLoadingMore] = useState(false)
  const [pageError, setPageError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    void (async () => {
      const userId = await readBrowserSessionUserId()
      if (!active || !userId) return
      setOwner(userId)
      if (initial) return
      try {
        const data = await latestInbox(userId)
        if (active) setInbox(data)
      } catch { /* Flag/SQL off or failed initial load: keep Home as before. */ }
    })()
    return () => { active = false }
  }, [initial])

  const hide = useCallback((id: string, value: boolean) => setHidden(prev => {
    const next = new Set(prev)
    if (value) next.add(id)
    else next.delete(id)
    return next
  }), [])

  const send = useCallback(async (item: BotInboxItem, body: object, keepalive = false) => {
    if (!owner) throw new Error("no owner")
    return apiFetchForOwner<BotReviewResponse>(`/api/v1/bot/requests/${encodeURIComponent(item.id)}/review`, owner,
      { method: "POST", body: JSON.stringify(body), cache: "no-store", credentials: "omit", keepalive })
  }, [owner])

  const flushAcceptance = useCallback((id: string) => {
    const entry = pending.current.get(id)
    if (!entry) return
    clearTimeout(entry.timer)
    pending.current.delete(id) // Transfer once, even when lifecycle events overlap.
    if (mounted.current) setWaiting([...pending.current.keys()])
    void entry.send().then(result => {
      if (mounted.current) setToast({ text: reviewResultMessage(result.review) })
    }).catch(error => {
      if (!mounted.current) return
      const code = errorCode(error)
      if (code !== "review_exists") hide(id, false)
      setToast({ text: reviewErrorMessage(code), failed: true })
    })
  }, [hide])

  useEffect(() => {
    mounted.current = true
    const drain = () => { for (const id of [...pending.current.keys()]) flushAcceptance(id) }
    const visibility = () => { if (document.visibilityState === "hidden") drain() }
    window.addEventListener("pagehide", drain)
    document.addEventListener("visibilitychange", visibility)
    return () => {
      mounted.current = false
      window.removeEventListener("pagehide", drain)
      document.removeEventListener("visibilitychange", visibility)
      drain()
    }
  }, [flushAcceptance])

  const accept = useCallback((item: BotInboxItem) => {
    if (!owner || pending.current.has(item.id)) return
    const body = acceptedBody(item, crypto.randomUUID())
    hide(item.id, true)
    const timer = setTimeout(() => flushAcceptance(item.id), UNDO_MS)
    pending.current.set(item.id, { timer, send: () => send(item, body, true) })
    setWaiting([...pending.current.keys()])
  }, [owner, hide, send, flushAcceptance])

  const undo = (id: string) => {
    const entry = pending.current.get(id)
    if (!entry) return
    clearTimeout(entry.timer)
    pending.current.delete(id)
    hide(id, false)
    setWaiting([...pending.current.keys()])
  }

  const loadPage = async (refresh = false) => {
    if (!owner || !inbox || paging.current) return
    const nextLimit = visibleLimit + INBOX_VISIBLE
    if (!refresh && inbox.items.filter(item => !hidden.has(item.id)).length > visibleLimit) {
      setVisibleLimit(nextLimit)
      return
    }
    if (!refresh && !inbox.next_cursor) return
    paging.current = true
    if (refresh) {
      setStale(true)
      setRedoId(null)
    }
    setLoadingMore(true)
    setPageError(null)
    try {
      const page = refresh || !inbox.next_cursor ? await latestInbox(owner)
        : await apiFetchForOwner<BotInbox>(`/api/v1/bot/inbox?cursor=${encodeURIComponent(inbox.next_cursor)}`, owner, { method: "GET", cache: "no-store" })
      if (!mounted.current) return
      if (refresh) {
        // A fresh count already excludes receipts saved since the first load.
        setHidden(current => new Set([...current].filter(id => pending.current.has(id) || page.items.some(item => item.id === id))))
        setInbox(page)
        setStale(false)
        setVisibleLimit(INBOX_VISIBLE)
        return
      }
      setInbox(current => {
        if (!current) return current
        const items = [...new Map([...current.items, ...page.items].map(item => [item.id, item])).values()]
        // Keep the initial count baseline: hidden includes local reviews since that snapshot.
        return { ...current, items, next_cursor: page.next_cursor ?? null }
      })
      setVisibleLimit(nextLimit)
    } catch {
      if (mounted.current) setPageError(refresh ? "点検結果を更新できませんでした。もう一度お試しください。" : "続きを取得できませんでした。もう一度「ほかの結果を表示」を押してください。")
    } finally {
      paging.current = false
      if (mounted.current) setLoadingMore(false)
    }
  }

  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => setToast(null), 4000)
    return () => clearTimeout(timer)
  }, [toast])

  if (!inbox) return null
  const total = inbox.next_cursor === null ? inbox.items.length : inbox.count
  // Keep receipt-only OK and undo available without exposing stale results.
  const cards = stale ? inbox.items.map(item => ({ ...item, draft_check: undefined,
    result_title: null, source_title: null, result_href: null, task: null })) : inbox.items
  const { visible, more } = inboxView(cards, total, hidden, visibleLimit)
  const waiting = waitingIds.map(id => ({ id, result_title: cards.find(item => item.id === id)?.result_title }))
  const showSection = visible.length > 0 || more > 0 || waiting.length > 0
  return <>
    {showSection && <section aria-label="朝の受け取り" className="mb-6">
      <div className="mb-2 px-1">
        <SectionHeading eyebrow="MORNING" title="朝の受け取り" />
      </div>
      {waiting.length > 0 && <div className="mb-3 max-h-[45dvh] space-y-2 overflow-y-auto">
        {waiting.map(item => <div key={item.id} role="status" className="flex items-center justify-between gap-3 rounded-xl border border-border-default bg-card px-4 py-3 text-sm text-text-primary">
          <span className="min-w-0 break-words">{item.result_title ?? "結果"}：受け取りの保存待ちです。</span>
          <button type="button" className="action-secondary shrink-0" onClick={() => undo(item.id)} aria-label={`元に戻す：${item.result_title ?? "結果"}`}>元に戻す</button>
        </div>)}
      </div>}
      <ul className="app-surface space-y-1 rounded-2xl p-2 sm:p-3">
        {visible.map(item => <li key={item.id} className="rounded-xl border-b border-border-default/40 px-3 py-3 last:border-b-0">
          <div className="flex items-start gap-3">
            <Inbox aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-brand" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-text-primary">{item.result_title ?? "結果のドキュメント"}</p>
              <p className="mt-0.5 truncate text-xs text-text-secondary">{item.source_title ?? "対象"}</p>
              <p className="mt-0.5 text-xs text-text-muted">{inboxArrivalLabel(item.completed_at, now)}・{item.bot_name}</p>
            </div>
          </div>
          {item.result_href && <DraftCheckBadge check={item.draft_check} />}
          {(!item.result_href || (item.source_kind === "task" && !item.task?.version)) && (
            <p className="mt-2 text-sm leading-6 text-text-secondary">「OK」では受け取りのみ記録します。</p>
          )}
          <div className="mt-2 grid grid-cols-3 gap-2 sm:ml-auto sm:max-w-[360px]">
            {item.result_href
              ? <Link className="action-secondary action-compact" href={item.result_href}>開く</Link>
              : <span className="action-secondary action-compact" aria-disabled="true">開く</span>}
            <button type="button" className="action-primary action-compact" onClick={() => accept(item)} disabled={!owner} aria-label={`OK：${item.result_title ?? "結果"}`}>OK</button>
            <button type="button" className="action-secondary action-compact" disabled={stale} onClick={() => setRedoId(item.id)}>やり直し</button>
          </div>
        </li>)}
        {(stale || visible.some(item => item.draft_check?.state === "pending")) && <li className="px-3 py-2">
          <button type="button" className="action-secondary min-h-11 w-full" disabled={loadingMore || !owner} onClick={() => void loadPage(true)}>点検結果を更新</button>
        </li>}
        {!stale && more > 0 && <li className="px-3 py-2">
          <button aria-busy={loadingMore} type="button" className="action-secondary w-full" disabled={loadingMore || !owner} onClick={() => void loadPage()} aria-label="ほかの結果を表示"><ActionLabel busy={loadingMore} pendingText="読み込み中…">{`ほか ${more} 件を表示`}</ActionLabel></button>
        </li>}
        {pageError && <li role="alert" className="px-3 py-2 text-sm text-status-failed">{pageError}</li>}
      </ul>
    </section>}
    {toast && (
      <div
        data-home-toast
        className="glass-surface glass-enter fixed inset-x-3 bottom-[calc(9.5rem+env(safe-area-inset-bottom))] z-[55] mx-auto flex max-w-md items-center gap-3 py-2 pl-4 pr-2 text-sm text-text-primary md:bottom-6"
        onKeyDown={event => {
          if (event.key === "Escape") setToast(null)
        }}
      >
        {toast.failed
          ? <CircleAlert aria-hidden className="h-5 w-5 shrink-0 text-status-failed" />
          : <CircleCheck aria-hidden className="h-5 w-5 shrink-0 text-brand" />}
        <p role={toast.failed ? "alert" : "status"} aria-atomic="true" className="min-w-0 flex-1 break-words leading-6">
          {"review" in toast ? reviewResultMessage(toast.review, showLimit) : toast.text}
        </p>
        <button
          type="button"
          aria-label="通知を閉じる"
          onClick={() => setToast(null)}
          className="action-icon shrink-0"
        >
          <X aria-hidden className="h-4 w-4" />
        </button>
      </div>
    )}
    {redoFor && <RedoSheet key={redoFor.id} item={redoFor} onClose={() => setRedoId(null)} onSubmit={async note => {
      const submittedDay = tokyoDay()
      const { review } = await send(redoFor, redoBody(note, crypto.randomUUID()))
      hide(redoFor.id, true)
      setRedoId(null)
      setToast({ review, day: review.reply?.usage_limited ? review.reply.usage_day ?? submittedDay : undefined })
    }} />}
  </>
}

function RedoSheet({ item, onClose, onSubmit }: { item: BotInboxItem; onClose: () => void; onSubmit: (note: string) => Promise<void> }) {
  const titleId = useId()
  const noteId = useId()
  const [note, setNote] = useState(() => item.result_href ? correctionNote(item.draft_check) : "")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const length = reviewNoteLength(note)
  const needsEdit = stripReferenceLines(note) !== note
  return <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40" onClick={busy ? undefined : onClose}>
    <div role="dialog" aria-modal="true" aria-labelledby={titleId} className="max-h-[90dvh] w-full max-w-[560px] overflow-y-auto overscroll-contain rounded-t-2xl border border-border-default bg-card p-4 pb-8 shadow-xl" onClick={event => event.stopPropagation()}>
      <h2 id={titleId} className="text-base font-semibold text-text-primary">やり直しを頼む</h2>
      <p className="mt-1 truncate text-xs text-text-secondary">{item.result_title ?? "結果のドキュメント"}・{item.bot_name}</p>
      <label htmlFor={noteId} className="mt-3 block text-sm text-text-primary">一言（必須）</label>
      <div role="group" aria-label="修正の候補" className="mt-2 flex flex-wrap gap-2">
        {REDO_SHORTCUTS.map(text => (
          <button key={text} type="button" disabled={busy || note.includes(text)}
            className="min-h-11 rounded-full border border-border-default bg-card px-3 py-2 text-xs text-text-secondary hover:bg-hover focus-visible:outline-2 focus-visible:outline-brand disabled:opacity-50"
            onClick={() => {
              const next = appendRedoNote(note, text)
              if (next === null) {
                setError(`追加すると${REVIEW_NOTE_MAX_CHARS}文字を超えます。一言を短くしてから追加してください。`)
                return
              }
              setNote(next)
              setError(null)
            }}>{text}</button>
        ))}
      </div>
      <textarea id={noteId} value={note} onChange={event => { setNote(event.target.value); setError(null) }} rows={3} disabled={busy}
        className="mt-1 w-full rounded-lg border border-border-default bg-transparent p-3 text-base text-text-primary focus-visible:outline-2 focus-visible:outline-brand"
        placeholder="例：もっと短く、冒頭を強く" aria-describedby={`${noteId}-count`} />
      <p id={`${noteId}-count`} className={`mt-1 text-right text-xs ${length > REVIEW_NOTE_MAX_CHARS ? "text-status-failed" : "text-text-muted"}`}>{length}/{REVIEW_NOTE_MAX_CHARS}</p>
      {(needsEdit || error) && <p role="alert" className="mt-1 text-sm text-status-failed">{needsEdit ? REFERENCE_EDIT_MESSAGE : error}</p>}
      <div className="mt-3 grid grid-cols-2 gap-2">
        <button type="button" className="action-secondary" onClick={onClose} disabled={busy}>やめる</button>
        <button aria-busy={busy} type="button" className="action-primary" disabled={busy || needsEdit || !reviewNoteValid(note)} onClick={() => {
          setBusy(true); setError(null)
          void onSubmit(note).catch(err => { setError(reviewErrorMessage(errorCode(err))); setBusy(false) })
        }}><ActionLabel busy={busy} pendingText="送信中…">やり直しを送る</ActionLabel></button>
      </div>
    </div>
  </div>
}
