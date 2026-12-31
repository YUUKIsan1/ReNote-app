"use client"

import { LoadingRows } from "@/components/common/LoadingRows"
import { useEffect, useState } from "react"
import { apiFetchForOwner } from "@/lib/api/client"
import type { ConversationTurn } from "@/lib/bot/conversations"
import { BotConversationHistory } from "./BotConversationHistory"
import { BotRequestSourceStateContext } from "./BotRequestSourceStateContext"
import type { BotRequestSourceReadiness } from "./BotRequestDockContext"
import { botHistoryFailure, BotRequestNotice, ConversationReply, useHistoryLimit } from "./BotRequestPanel"

type Page = { requests: ConversationTurn[]; truncated: boolean }

/** The existing owner-only endpoint, across Tasks and Documents. No eager thread reads. */
export function BotRequestHistoryList({ owner, sourceReadiness, onBusyChange }: {
  owner: string; sourceReadiness?: BotRequestSourceReadiness | null; onBusyChange: (busy: boolean) => void
}) {
  const limit = useHistoryLimit(owner)
  const [revision, setRevision] = useState(0)
  const key = `${owner}:${revision}`
  const [page, setPage] = useState({ key: "", owner: "", result: null as Page | null, failure: null as ReturnType<typeof botHistoryFailure> | null })
  useEffect(() => {
    let active = true
    const controller = new AbortController()
    void apiFetchForOwner<Page>("/api/v1/bot/requests", owner, {
      cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
    }).then(result => {
      if (active) setPage({ key, owner, result, failure: null })
    }).catch(cause => {
      if (active) setPage(current => ({
        key, owner, result: current.owner === owner ? current.result : null,
        failure: botHistoryFailure(cause),
      }))
    })
    return () => { active = false; controller.abort() }
  }, [owner, revision, key])
  const loaded = page.key === key
  const result = page.owner === owner ? page.result : null
  const refresh = () => setRevision(value => value + 1)
  if (!loaded && !result) return <LoadingRows label="履歴一覧を読み込んでいます…" />
  const notice = page.failure && <BotRequestNotice {...page.failure} hasHistory={Boolean(result?.requests.length)}
    retry={result?.requests.length ? undefined : refresh} busy={!loaded} />
  if (!result) return <>{limit.notice}{notice}</>
  if (!result.requests.length) return <div className="space-y-3">
    {limit.notice}
    <h2 className="text-base font-semibold">履歴一覧</h2>
    {notice ?? <>
      <p className="text-sm text-text-secondary">依頼の履歴はまだありません。「依頼する」からBotに依頼できます。</p>
      <button disabled={!loaded} type="button" className="action-secondary" onClick={refresh}>履歴を再取得</button>
    </>}
  </div>
  return <div aria-busy={!loaded} className="space-y-3">
    {limit.notice}
    {!loaded && <p role="status" className="text-sm text-text-secondary">履歴一覧を更新しています…</p>}
    <BotConversationHistory listDetail blocked={!loaded} resultsCurrent={loaded && !page.failure} owner={owner} rows={result.requests} truncated={result.truncated} error={notice} revision={revision} onRefresh={refresh} onBusyChange={onBusyChange} renderReply={(turn, done, busy, close) => {
    const id = turn.source_id
    const sourceState = sourceReadiness?.owner === owner && sourceReadiness.kind === turn.source_kind && sourceReadiness.id === id ? sourceReadiness : { blockedReason: null }
    return id && /^[1-9][0-9]{0,18}$/.test(id) && (turn.source_kind === "task" || turn.source_kind === "document")
      ? <BotRequestSourceStateContext.Provider key={turn.id} value={sourceState}><ConversationReply owner={owner} sourceKind={turn.source_kind} sourceId={id} turn={turn} onClose={close} onSaved={limited => { limit.saved(limited); done() }} onBusyChange={busy} /></BotRequestSourceStateContext.Provider>
      : <p role="status" className="text-sm text-text-secondary">依頼の対象を確認できません。対象を開いて確認してください。</p>
  }} />
  </div>
}
