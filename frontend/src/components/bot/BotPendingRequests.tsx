"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { BotRequestPendingGuide } from "./BotRequestPendingGuide"
import { ApiException, apiFetchForOwner } from "@/lib/api/client"
import { BOT_BUTTON } from "@/lib/bot/contracts"
import { isBotRequestsUiEnabled } from "@/lib/launch-flags"
import { requestDisconnected, requestIsOpen } from "@/lib/bot/requests"

type Item = { connection_disconnected?: boolean; id: string; source_href: string; state: string; expires_at?: string; instruction?: string; wake_state?: string | null }
type Page = { requests: Item[]; truncated: boolean }
const validSource = (href: string) => /^\/(?:tasks|documents)\/[1-9][0-9]{0,18}$/.test(href)

export function BotPendingRequests({ owner, compact = false }: { owner: string; compact?: boolean }) {
  return isBotRequestsUiEnabled() ? <PendingRequests key={owner} owner={owner} compact={compact} /> : null
}

function PendingRequests({ owner, compact }: { owner: string; compact: boolean }) {
  const [page, setPage] = useState<Page | null>(null)
  const [error, setError] = useState(false)
  const [busy, setBusy] = useState(false)
  const alive = useRef(false)
  const generation = useRef(0)
  const load = useCallback(() => {
    const request = ++generation.current
    return apiFetchForOwner<Page>("/api/v1/bot/requests", owner, { cache: "no-store", signal: AbortSignal.timeout(15000) })
      .then(next => { if (alive.current && request === generation.current) setPage(next) })
      .catch(cause => { if (alive.current && request === generation.current && !(cause instanceof ApiException && cause.status === 404)) setError(true) })
      .finally(() => { if (alive.current && request === generation.current) setBusy(false) })
  }, [owner])
  useEffect(() => {
    alive.current = true
    void load()
    return () => { alive.current = false; generation.current += 1 }
  }, [load])
  const pending = page?.requests.filter(item => requestIsOpen(item.state, item.expires_at) && validSource(item.source_href)) ?? []
  if (!error && !busy && !pending.length && !page?.truncated) return null
  const reachable = pending.filter(item => !requestDisconnected(item))
  const summaries = (items: Item[]) => items.map(item => (
    <li key={item.id} className="line-clamp-2 break-words text-sm text-text-secondary">{requestDisconnected(item) && "接続切れ・履歴から出し直してください　"}{item.instruction || "依頼文なし"}</li>
  ))
  const content = (
    <section aria-label="未処理の依頼の確認" aria-busy={busy} className="space-y-3 rounded-lg border border-border-default bg-card p-4">
      {error ? <>
        <p className="text-sm leading-6 text-text-secondary">未処理の依頼を確認できませんでした。保存時にも確認します。</p>
        <button className={`${BOT_BUTTON} border border-border-default hover:bg-hover`} disabled={busy} onClick={() => { setBusy(true); setError(false); void load() }} type="button">未処理の依頼を再取得</button>
      </> : <>
        {pending.length > 0 && <>
          <h3 className="text-sm font-semibold text-text-primary">未処理の依頼があります</h3>
          <p className="text-sm leading-6 text-text-secondary">別の担当への依頼も含みます。依頼先に未処理がある場合は、先にその依頼を確認してください。</p>
          {reachable.length > 0 && <BotRequestPendingGuide notificationAccepted={reachable.every(item => item.wake_state === "accepted")} />}
          <ul className="space-y-3">{summaries(pending.slice(0, 3))}</ul>
          {pending.length > 3 && <details><summary className="flex min-h-11 cursor-pointer items-center text-sm text-text-secondary">ほかの未処理の依頼を確認（{pending.length - 3}件）</summary><ul className="mt-3 space-y-3">{summaries(pending.slice(3))}</ul></details>}
        </>}
        <button className={`${BOT_BUTTON} border border-border-default hover:bg-hover`} disabled={busy} onClick={() => { setBusy(true); void load() }} type="button">{busy ? "確認しています…" : "未処理を再確認"}</button>
        {page?.truncated && <p className="text-sm leading-6 text-text-secondary">表示範囲外にも依頼がある場合があります。保存時に依頼先の未処理を確認します。</p>}
      </>}
    </section>
  )
  if (!compact) return content
  return <details className="space-y-3">
    <summary className={`${BOT_BUTTON} w-full cursor-pointer justify-between gap-3 border border-border-default hover:bg-hover`}>
      <span>{error ? "未処理の依頼を確認できません" : pending.length ? `未処理の依頼があります（${pending.length}件${page?.truncated ? "以上" : ""}）` : "未処理の依頼を確認"}</span>
      <span aria-hidden="true">⌄</span>
    </summary>
    {content}
  </details>
}
