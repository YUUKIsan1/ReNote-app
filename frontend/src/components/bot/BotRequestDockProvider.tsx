"use client"

import { LoadingRows } from "@/components/common/LoadingRows"
import { RetryLabel } from "@/components/common/ActionFeedback"
import { Suspense, useCallback, useEffect, useId, useState, type ReactNode } from "react"
import { usePathname, useSearchParams } from "next/navigation"
import { Search, UserRound } from "lucide-react"
import Link, { BotRequestSeparateNavigation } from "./BotRequestLink"
import { apiFetchForOwner } from "@/lib/api/client"
import { isBotRequestsUiEnabled, isPostsEnabled } from "@/lib/launch-flags"
import { botRequestKeepsTaskOpen, botRequestSourceFromLocation, type BotRequestSource } from "@/lib/bot/request-source"
import { TaskDetailDialog, useTaskDetailCloseGuard } from "@/components/tasks/TaskDetailDialog"
import { BotRequestSourceStateContext } from "./BotRequestSourceStateContext"
import { BotRequestDockContext, type BotRequestSourceReadiness } from "./BotRequestDockContext"
import type { InstructionReference } from "../../../../shared/bot-references.ts"
import type { BotRequestPreferences } from "@/lib/bot/conversations"
import { BotRequestHistoryList } from "./BotRequestHistoryList"
import { BotRequestComposer } from "./BotRequestPanel"

const field = "min-h-11 w-full rounded-lg border border-border-default bg-card px-3 py-3 text-base text-text-primary outline-none focus:border-brand focus:ring-2 focus:ring-brand/20 disabled:opacity-50"

export function BotRequestDockProvider({ owner, children }: { owner: string | null; children: ReactNode }) {
  const [session, setSession] = useState({ owner, open: false, opening: 0, fromTask: false })
  if (session.owner !== owner) setSession({ owner, open: false, opening: session.opening + 1, fromTask: false })
  const [sourceReadiness, setSourceReadiness] = useState<(BotRequestSourceReadiness & { token: symbol }) | null>(null)
  const registerSource = useCallback((source: BotRequestSourceReadiness) => {
    const token = Symbol()
    setSourceReadiness({ ...source, token })
    return () => setSourceReadiness(current => current?.token === token ? null : current)
  }, [])
  const enabled = Boolean(owner && isBotRequestsUiEnabled())
  const open = enabled && session.owner === owner && session.open
  const dialogId = useId()
  return <BotRequestDockContext.Provider value={enabled ? {
    registerSource,
    open: () => setSession(current => ({ ...current, open: true, opening: current.open ? current.opening : current.opening + 1, fromTask: current.open ? current.fromTask : botRequestKeepsTaskOpen(window.location.pathname, Boolean(document.querySelector('[role="dialog"]:is([aria-label="タスク詳細"],[aria-label="ドキュメント詳細"])'))) })), expanded: open, dialogId,
  } : null}>
    {children}
    {enabled && owner && <Suspense fallback={null}><OwnedDock key={owner} owner={owner} sourceReadiness={sourceReadiness?.owner === owner ? sourceReadiness : null} open={open} opening={session.opening} fromTask={session.fromTask} dialogId={dialogId} onClose={() => setSession(current => ({ ...current, open: false }))} /></Suspense>}
  </BotRequestDockContext.Provider>
}

function OwnedDock({ owner, sourceReadiness, open, opening, fromTask, dialogId, onClose }: { sourceReadiness: BotRequestSourceReadiness | null; owner: string; open: boolean; opening: number; fromTask: boolean; dialogId: string; onClose: () => void }) {
  const pathname = usePathname()
  const params = useSearchParams()
  const [draft, setDraft] = useState(() => ({ opening, target: null as BotRequestSource | null, instruction: "", references: [] as InstructionReference[], preferences: { mode: "deadline", deadline: "" } as BotRequestPreferences, operationId: crypto.randomUUID() }))
  const agentPickerId = useId()
  const [hasAgentChoices, setHasAgentChoices] = useState(false)
  const [agentPickerOpen, setAgentPickerOpen] = useState(false)
  const [view, setView] = useState<"compose" | "history">("compose")
  const [kind, setKind] = useState<"task" | "document">("task")
  const [query, setQuery] = useState("")
  const [page, setPage] = useState({ key: "", items: [] as BotRequestSource[], loading: true, error: false })
  const [retry, setRetry] = useState(0)
  const [busy, setBusy] = useState(false)
  const searchKey = `${kind}:${query}:${retry}`
  if (draft.opening !== opening) {
    setView("compose")
    setAgentPickerOpen(false)
    const target = draft.instruction || draft.references.length ? draft.target : botRequestSourceFromLocation(pathname, params.toString()) ?? draft.target
    setDraft(current => ({ ...current, opening, target }))
    if (target && kind !== target.kind) setKind(target.kind)
  }

  useEffect(() => {
    if (!open || view !== "compose") return
    let active = true
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 15000)
    const timer = setTimeout(() => {
      const search = new URLSearchParams({ limit: "20" })
      if (kind === "document" && !isPostsEnabled()) search.set("document_kind", "knowledge")
      if (query.trim()) search.set("q", query.trim())
      const path = kind === "task" ? "/api/v1/tasks" : "/api/v1/documents"
      void apiFetchForOwner<{ tasks?: { id: string; title: string }[]; documents?: { id: string; title: string; protection_enabled?: boolean; locked?: boolean }[] }>(`${path}?${search}`, owner, { cache: "no-store", signal: controller.signal }).then(result => {
        if (!active) return
        const rows = kind === "task" ? result.tasks : result.documents?.filter(doc => !doc.protection_enabled && !doc.locked)
        setPage({ key: searchKey, items: (rows ?? []).map(item => ({ kind, id: item.id, label: item.title || "無題" })), loading: false, error: false })
      }).catch(() => { if (active) setPage({ key: searchKey, items: [], loading: false, error: true }) })
    }, 250)
    return () => { active = false; clearTimeout(timer); clearTimeout(timeout); controller.abort() }
  }, [open, view, owner, kind, query, retry, searchKey])

  const verifiedTitle = useCallback((sourceKind: "task" | "document", sourceId: string, title: string) => {
    if (!title) return
    setDraft(current => current.target?.kind === sourceKind && current.target.id === sourceId && current.target.label !== title
      ? { ...current, target: { ...current.target, label: title } } : current)
  }, [])
  const target = draft.target
  const sourceState = sourceReadiness && target && sourceReadiness.kind === target.kind && sourceReadiness.id === target.id ? sourceReadiness : { blockedReason: null }
  const loaded = page.key === searchKey
  const items = loaded ? page.items : []
  const choose = (next: BotRequestSource | null) => { setAgentPickerOpen(false); setDraft(current => ({ ...current, target: next, references: [], preferences: { mode: "deadline", deadline: "" }, operationId: crypto.randomUUID() })) }
  if (!open) return null
  return <TaskDetailDialog id={dialogId} onClose={onClose} presentation="modal" size="compact" layer="bot" title="Botに依頼" headerAction={hasAgentChoices && view === "compose" && <button type="button" aria-label="担当エージェントを選ぶ" aria-haspopup="listbox" aria-controls={agentPickerId} aria-expanded={agentPickerOpen} disabled={busy} title="担当エージェントを選ぶ" onClick={() => setAgentPickerOpen(value => !value)} className="grid h-11 w-11 place-items-center rounded-full bg-brand text-brand-foreground outline-none hover:bg-brand-hover focus-visible:ring-2 focus-visible:ring-brand/40 disabled:opacity-50"><UserRound aria-hidden className="h-5 w-5" /></button>}>
    <DockCloseGuard busy={busy} />
    <BotRequestSourceStateContext.Provider value={sourceState}><BotRequestSeparateNavigation.Provider value={fromTask}>
    <div className="space-y-4" onClickCapture={event => {
      const anchor = event.target instanceof Element ? event.target.closest("a[href]") : null
      if (!anchor) return
      if (busy) { event.preventDefault(); event.stopPropagation() }
      else onClose()
    }}>
      <div role="group" aria-label="Bot依頼の表示" className="grid grid-cols-2 gap-2 rounded-lg border border-border-default p-1">
        {([['compose', '依頼する'], ['history', '履歴一覧']] as const).map(([value, label]) => <button key={value} type="button" aria-pressed={view === value} disabled={busy} onClick={() => { setView(value); setAgentPickerOpen(false) }} className={`min-h-11 rounded-md px-3 py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-brand disabled:opacity-50 ${view === value ? "bg-hover text-text-primary" : "text-text-secondary hover:bg-hover"}`}>{label}</button>)}
      </div>
      {fromTask && <p className="text-xs leading-5 text-text-muted">設定・結果のリンクは別タブで開き、編集中の画面を残します。</p>}
      <div hidden={view !== "compose"} className="space-y-4">
      {!target && <fieldset disabled={busy} className="min-w-0 rounded-lg border border-border-default bg-card p-4">
        <legend className="px-1 text-sm font-semibold text-text-primary"><span aria-hidden className="mr-2 text-brand">1</span>依頼する対象</legend>
        <div className="space-y-3">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="text-sm text-text-secondary">対象の種類<select className={`mt-2 ${field}`} value={kind} onChange={event => { setKind(event.target.value as "task" | "document"); setQuery(""); choose(null) }}><option value="task">タスク</option><option value="document">ドキュメント</option></select></label>
          <label className="text-sm text-text-secondary">対象をタイトルで探す<div className="relative mt-2"><Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-muted" /><input type="search" className={`${field} pl-10`} maxLength={200} value={query} onChange={event => setQuery(event.target.value)} placeholder="タイトルを入力" /></div></label>
        </div>
        {!loaded || page.loading ? <LoadingRows label="対象を読み込んでいます…" /> : page.error ? <div role="alert" className="space-y-2 text-sm text-text-primary"><p>対象を取得できませんでした。</p><button className="action-secondary" type="button" onClick={() => setRetry(value => value + 1)}><RetryLabel /></button></div> : <>
          <label className="block text-sm text-text-secondary">対象を選ぶ<select className={`mt-2 ${field}`} value="" onChange={event => choose(items.find(item => item.id === event.target.value) ?? null)}>
            <option value="">選んでください</option>
            {items.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select></label>
          {items.length === 0 && <p className="text-sm leading-6 text-text-secondary">該当する対象がありません。タイトルを変えて探すか、タスク・ドキュメントを作成してください。</p>}
          <p className="text-xs leading-5 text-text-muted">候補は最大20件です。見つからない場合はタイトルで絞り込めます。</p>
        </>}
        </div>
      </fieldset>}
      {target ? <BotRequestComposer active={view === "compose"} agentPicker={{ id: agentPickerId, open: agentPickerOpen, onOpenChange: setAgentPickerOpen, onAvailable: setHasAgentChoices }} showHistory={false} onChangeSource={() => { choose(null); setQuery("") }} onPreviewTitle={verifiedTitle} key={`${target.kind}:${target.id}`} owner={owner} sourceKind={target.kind} sourceId={target.id}
        initialPreferences={draft.preferences} onPreferencesChange={preferences => setDraft(current => ({ ...current, preferences }))}
        referenceSelection={{ references: draft.references, onChange: references => setDraft(current => ({ ...current, references })) }}
        instruction={draft.instruction} operationId={draft.operationId} onBusyChange={setBusy}
        onInstructionChange={instruction => setDraft(current => ({ ...current, instruction }))} onClose={onClose}
        onSaved={() => setDraft(current => current.target?.kind === target.kind && current.target.id === target.id && current.operationId === draft.operationId ? { ...current, instruction: "", references: [], operationId: crypto.randomUUID() } : current)} />
        : <p className="rounded-lg border border-border-default p-4 text-sm leading-6 text-text-secondary">まず依頼するタスクかドキュメントを選んでください。<Link href="/tasks" className="ml-1 inline-flex min-h-11 items-center text-brand underline underline-offset-4">タスク一覧を開く</Link></p>}
      </div>
      {view === "history" && <BotRequestHistoryList key={owner} owner={owner} sourceReadiness={sourceReadiness} onBusyChange={setBusy} />}
    </div>
    </BotRequestSeparateNavigation.Provider></BotRequestSourceStateContext.Provider>
  </TaskDetailDialog>
}

function DockCloseGuard({ busy }: { busy: boolean }) {
  useTaskDetailCloseGuard(useCallback(() => !busy, [busy]), busy)
  return null
}
