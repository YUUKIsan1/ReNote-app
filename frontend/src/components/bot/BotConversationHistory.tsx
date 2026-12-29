"use client"

import { DraftCheckBadge } from "./DraftCheckBadge"
import { LoadingRows } from "@/components/common/LoadingRows"
import { RetryLabel } from "@/components/common/ActionFeedback"
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react"
import { apiFetchForOwner } from "@/lib/api/client"
import { conversationItems, draftCorrection, type ConversationTurn } from "@/lib/bot/conversations"
import { canRetryWake, knownWake, requestIsOpen, requestDisconnected, historyStateLabel, DISCONNECTED_GUIDE, REFERENCE_HOLD_GUIDE, REISSUED_NOTICE, wakeMessage } from "@/lib/bot/requests"
import Link from "./BotRequestLink"
import { BotRequestPendingGuide } from "./BotRequestPendingGuide"

const dateLabel = (value: string) => new Date(value).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })
type Thread = { requests: ConversationTurn[]; truncated: boolean }

export function BotConversationHistory({ listDetail = false, owner, rows, truncated, error, revision, resultsCurrent, blocked = false, showGuide = true, onBusyChange, onRefresh, renderReply }: {
  listDetail?: boolean; owner: string; rows: ConversationTurn[]; truncated: boolean; error: ReactNode; revision: number; resultsCurrent: boolean; blocked?: boolean; showGuide?: boolean
  onBusyChange?: (busy: boolean) => void; onRefresh: () => void
  renderReply: (turn: ConversationTurn, onSaved: () => void, onBusy: (busy: boolean) => void, onClose: () => void) => ReactNode
}) {
  const titleId = useId()
  const [openRoot, setOpenRoot] = useState<string | null>(null)
  const [page, setPage] = useState({ key: "", thread: null as Thread | null, error: null as string | null })
  const [actionError, setActionError] = useState<string | null>(null)
  const [refresh, setRefresh] = useState(0)
  const [reply, setReply] = useState<{ owner: string; turn: ConversationTurn } | null>(null)
  // Only an ordinary user-authored reply can outlive a result refresh.
  const staleCorrection = Boolean(reply?.turn.draft_check && (!resultsCurrent || reply.owner !== owner))
  if (staleCorrection) setReply(null)
  const replying = !staleCorrection && reply?.owner === owner ? reply.turn : null
  const [reissued, setReissued] = useState<string | null>(null)
  const [replyBusy, setReplyBusy] = useState(false)
  const [actionBusy, setActionBusy] = useState(false)
  const generation = useRef(0)
  const detailTitle = useRef<HTMLHeadingElement | null>(null)
  const itemButtons = useRef(new Map<string, HTMLButtonElement>())
  const returnRoot = useRef<string | null>(null)
  useEffect(() => {
    if (!listDetail) return
    if (openRoot) detailTitle.current?.focus()
    else if (returnRoot.current) itemButtons.current.get(returnRoot.current)?.focus()
  }, [listDetail, openRoot])
  const requestKey = `${owner}:${openRoot}:${revision}:${refresh}`
  const selectedRow = rows.find(row => (row.conversation_id ?? row.id) === openRoot)
  const legacy = Boolean(selectedRow && !selectedRow.conversation_id)
  const loaded = legacy || page.key === requestKey
  const thread = legacy && selectedRow ? { requests: [selectedRow], truncated: false } : loaded ? page.thread : null
  const threadError = actionError ?? (loaded ? page.error : null)
  const loading = Boolean(openRoot && !loaded)
  const locked = blocked || replyBusy || actionBusy
  const setReplyPending = useCallback((busy: boolean) => setReplyBusy(busy), [])
  useEffect(() => { onBusyChange?.(replyBusy || actionBusy); return () => onBusyChange?.(false) }, [replyBusy, actionBusy, onBusyChange])

  useEffect(() => {
    const current = ++generation.current
    if (!openRoot || legacy) return
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 15000)
    void apiFetchForOwner<Thread>(`/api/v1/bot/requests?conversation_id=${encodeURIComponent(openRoot)}`, owner, { cache: "no-store", signal: controller.signal })
      .then(thread => { if (current === generation.current) setPage({ key: requestKey, thread, error: null }) })
      .catch(() => { if (current === generation.current) setPage({ key: requestKey, thread: null, error: "履歴を取得できませんでした。「履歴を再取得」から確認してください。" }) })
      .finally(() => clearTimeout(timer))
    return () => { generation.current += 1; clearTimeout(timer); controller.abort() }
  }, [owner, openRoot, legacy, revision, refresh, requestKey])

  const items = conversationItems(rows)
  const displayed = listDetail && openRoot ? items.filter(row => (row.conversation_id ?? row.id) === openRoot) : items
  const latest = thread?.requests.at(-1)
  const disconnected = latest && requestDisconnected(latest)
  const reachable = rows.filter(row => requestIsOpen(row.state, row.expires_at) && !row.reference_needs_edit && !requestDisconnected(row))
  const latestWake = knownWake(rows.find(row => row.id === latest?.id)?.wake_state)
  return <section aria-labelledby={titleId} className="space-y-3">
    {listDetail && openRoot && <button type="button" className="action-secondary" disabled={locked} onClick={() => { setOpenRoot(null); setReply(null); setActionError(null) }}>履歴一覧に戻る</button>}
    <div className="flex flex-wrap items-center justify-between gap-2"><h3 ref={detailTitle} tabIndex={-1} id={titleId} className="text-sm font-semibold text-text-primary">{listDetail ? openRoot ? "依頼・返信" : "履歴一覧" : "依頼の履歴"}</h3><button type="button" className="action-secondary" disabled={locked || loading || Boolean(replying && !replying.draft_check)} onClick={() => { setActionError(null); setReply(null); onRefresh(); setRefresh(value => value + 1) }}>{error || threadError ? <RetryLabel /> : "履歴を再取得"}</button></div>
    {error}
    {showGuide && !listDetail && reachable.length > 0 && <BotRequestPendingGuide notificationAccepted={reachable.every(row => row.wake_state === "accepted")} />}
    {listDetail && openRoot && !displayed.length && <p role="status" className="text-sm text-text-secondary">この依頼は最新の一覧にありません。「履歴一覧に戻る」から確認してください。</p>}
    <ul className="space-y-3">
      {displayed.map(item => {
        const root = item.conversation_id ?? item.id
        const expanded = openRoot === root
        return <li key={root} className="overflow-hidden rounded-lg border border-border-default bg-card">
          {!(listDetail && expanded) && <button ref={node => { if (node) itemButtons.current.set(root, node); else itemButtons.current.delete(root) }} type="button" className="min-h-11 w-full space-y-2 p-3 text-left hover:bg-hover focus-visible:outline-2 focus-visible:outline-brand" aria-expanded={expanded} disabled={locked} onClick={() => { returnRoot.current = root; setActionError(null); setReply(null); setRefresh(value => value + 1); setOpenRoot(expanded ? null : root) }}>
            <span className="flex items-start justify-between gap-3"><span className="line-clamp-2 min-w-0 text-sm font-medium text-text-primary">{item.instruction || "Botへの依頼"}</span><span className="shrink-0 rounded-md bg-hover px-2 py-1 text-xs text-text-secondary">{historyStateLabel(item)}</span></span>
            <span className="block text-xs text-text-muted">{listDetail && `${item.source_kind === "task" ? "タスク" : "ドキュメント"}への依頼 · `}{dateLabel(item.created_at)}{item.due_at ? ` · 完了希望 ${dateLabel(item.due_at)}` : item.request_mode === "immediate" ? " · 即時通知" : ""}</span>
            {requestDisconnected(item) && !expanded && reissued !== item.id && <span className="block text-sm leading-6 text-text-primary">{DISCONNECTED_GUIDE}</span>}
            {!item.reference_needs_edit && !requestDisconnected(item) && item.request_mode === "immediate" && requestIsOpen(item.state, item.expires_at) && <span className="block text-xs leading-5 text-text-secondary">{wakeMessage(knownWake(item.wake_state) ?? "unconfigured")}</span>}
            <span className="block text-xs text-brand">{expanded ? "往復を閉じる" : "依頼・返信を見る"}</span>
          </button>}
          {expanded && <div className="space-y-4 border-t border-border-default p-3" aria-busy={loading}>
            {listDetail && <Link className="action-secondary" href={item.source_href}>対象の{item.source_kind === "task" ? "タスク" : "ドキュメント"}を開く</Link>}
            {loading && <LoadingRows label="往復を確認しています…" rows={1} />}
            {threadError && <p role="alert" className="text-sm text-status-failed">{threadError}</p>}
            {thread?.truncated && <p className="text-xs leading-5 text-text-muted">最新50件を表示しています。保持期間を過ぎた依頼は表示されません。</p>}
            <ol className="space-y-4">{thread?.requests.map(turn => <li key={turn.id} className="space-y-3">
              <div className="rounded-lg border border-border-default p-3"><p className="text-xs font-semibold text-text-secondary">あなたの依頼 · {dateLabel(turn.created_at)}</p><p className="mt-2 whitespace-pre-wrap break-words text-sm leading-6 text-text-primary">{turn.instruction}</p>{turn.due_at && <p className="mt-2 text-xs text-text-muted">完了希望: {dateLabel(turn.due_at)}</p>}<p className="mt-2 text-xs text-text-secondary">{historyStateLabel(turn)}</p></div>
              {resultsCurrent && turn.state === "completed" && <div className="ml-3 space-y-2 rounded-lg bg-hover p-3">
                <p className="text-xs font-semibold text-brand">Botからの返信</p>
                {turn.result_available === false || !turn.result_href
                  ? <p className="text-sm text-text-secondary">返信先のドキュメントは削除されたか、表示できません。</p>
                  : <>
                    {turn.result_title && <p className="text-sm font-medium text-text-primary">{turn.result_title}</p>}
                    {turn.result_text && <p className="whitespace-pre-wrap break-words text-sm leading-6 text-text-primary">{turn.result_text}</p>}
                    {turn.result_text_truncated && <p className="text-xs text-text-muted">本文の一部です。全文は結果から確認できます。</p>}
                    <DraftCheckBadge check={turn.draft_check} />
                    <Link className="action-secondary" href={turn.result_href}>結果を開く</Link>
                  </>}
              </div>}
            </li>)}</ol>
            {latest && requestIsOpen(latest.state, latest.expires_at) && <div className="space-y-3">
              {disconnected && reissued === latest.id
                ? <p role="status" className="text-sm text-text-primary">{REISSUED_NOTICE}</p>
                : <p className="text-sm leading-6 text-text-secondary">{disconnected ? DISCONNECTED_GUIDE : latest.reference_needs_edit ? REFERENCE_HOLD_GUIDE : "Botからの返信を待っています。「履歴を再取得」で状態を確認できます。"}</p>}
              <div className="flex flex-wrap gap-2">
                {disconnected && reissued !== latest.id && !replying && <button type="button" className="action-secondary" disabled={locked || loading} onClick={() => setReply({ owner, turn: latest })}>出し直す</button>}
                <button type="button" className="action-danger" disabled={locked || loading} onClick={() => void actOnRequest(latest.id, "cancel")}>依頼を取り消す</button>
                {!disconnected && !latest.reference_needs_edit && latestWake && canRetryWake(latestWake) && <button type="button" className="action-secondary" disabled={locked || loading} onClick={() => void actOnRequest(latest.id, "wake")}>通知を再送する</button>}
              </div>
            </div>}
            {!legacy && latest?.state === "completed" && latest.operation === "create_document_draft" && !replying && <>
              {resultsCurrent && draftCorrection(latest) && <button type="button" className="action-secondary w-full" disabled={locked || loading} onClick={() => setReply({ owner, turn: latest })}>注意点を添えてやり直しを依頼</button>}
              <button type="button" className="action-primary w-full" disabled={locked || loading} onClick={() => setReply({ owner, turn: { ...latest, draft_check: undefined } })}>続けて依頼する</button>
            </>}
            {replying && renderReply(replying, () => {
              if (requestDisconnected(replying)) setReissued(replying.id)
              setReply(null)
              onRefresh()
              setRefresh(value => value + 1)
            }, setReplyPending, () => setReply(null))}
          </div>}
        </li>
      })}
    </ul>
    {truncated && (!listDetail || !openRoot) && <p className="text-xs text-text-muted">古い依頼は表示していません。</p>}
  </section>

  async function actOnRequest(id: string, action: "cancel" | "wake") {
    if (locked || loading) return
    const current = generation.current
    setActionBusy(true)
    setActionError(null)
    try {
      await apiFetchForOwner(`/api/v1/bot/requests/${id}/${action}`, owner, { method: "POST", body: "{}", cache: "no-store" })
      if (current !== generation.current) return
      setReply(null)
      onRefresh(); setRefresh(value => value + 1)
    } catch { if (current === generation.current) setActionError(action === "cancel" ? "取り消しを確認できませんでした。履歴を再取得して状態を確認してください。" : "通知の再送を確認できませんでした。履歴を再取得し、接続設定を確認してください。") }
    finally { setActionBusy(false) }
  }
}
