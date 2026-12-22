"use client"
import { LoadingRows } from "@/components/common/LoadingRows"
import { ActionLabel, RetryLabel } from "@/components/common/ActionFeedback"
import Link from "next/link"
import { useCallback, useEffect, useId, useRef, useState } from "react"
import { ApiException } from "@/lib/api/client"
import { fetchDocumentPage } from "@/lib/api/documents"
import { isBotStyleNoteEnabled } from "@/lib/launch-flags"
import { readBotStyleSettings, saveBotStyleSettings, type BotStyleSettings as Settings, type StyleReference } from "@/lib/bot/style"
const field = "min-h-11 w-full min-w-0 rounded-lg border border-border-default bg-primary px-3 py-2 text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
const preparing = (error: unknown) => error instanceof ApiException && ["bot_style_unavailable", "not_found"].includes(error.error.code)

export function BotStyleSettings({ owner }: { owner: string }) {
  return isBotStyleNoteEnabled() ? <BotStyleSettingsCard key={owner} owner={owner} /> : null
}
export function BotStyleSettingsCard({ owner }: { owner: string }) {
  const [saved, setSaved] = useState<Settings | null>(null)
  const [style, setStyle] = useState<StyleReference | null>(null)
  const [metrics, setMetrics] = useState<StyleReference | null>(null)
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null), [notice, setNotice] = useState<string | null>(null)
  const [unavailable, setUnavailable] = useState(false)
  const alive = useRef(true), saving = useRef(false)
  const load = useCallback((signal?: AbortSignal) => readBotStyleSettings(owner, signal)
    .then(data => {
      if (!alive.current || signal?.aborted) return
      setSaved(data); setStyle(data.style_document); setMetrics(data.metrics_sheet)
    }).catch((e: unknown) => {
      if (!alive.current || signal?.aborted) return
      if (preparing(e)) setUnavailable(true)
      else setError("設定を取得できませんでした。再取得してください。")
    }).finally(() => { if (alive.current && !signal?.aborted) setLoading(false) }), [owner])
  useEffect(() => {
    alive.current = true
    const controller = new AbortController()
    void load(controller.signal)
    return () => { alive.current = false; controller.abort() }
  }, [load])
  function retry() { setLoading(true); setError(null); setUnavailable(false); void load() }
  async function save() {
    if (!saved || saving.current) return
    saving.current = true; setBusy(true); setError(null); setNotice(null)
    try {
      const data = await saveBotStyleSettings(owner, { style_document_id: style?.id ?? null, metrics_sheet_id: metrics?.id ?? null })
      if (!alive.current) return
      setSaved(data); setStyle(data.style_document); setMetrics(data.metrics_sheet); setNotice("Botに読ませるものを保存しました。")
    } catch (e) {
      if (!alive.current) return
      if (preparing(e)) setUnavailable(true)
      else setError("保存を確認できませんでした。選択内容を確認して保存し直してください。")
    } finally { saving.current = false; if (alive.current) setBusy(false) }
  }
  const changed = saved && (style?.id !== saved.style_document?.id || metrics?.id !== saved.metrics_sheet?.id)
  return <section aria-label="Botに読ませるもの" aria-busy={loading || busy} className="min-w-0 space-y-4 rounded-xl border border-border-default bg-card p-5">
    <h2 className="text-base font-semibold">Botに読ませるもの</h2>
    <p className="text-sm leading-6 text-text-secondary">選んだページの本文・シートの新しい20行・直近20件のOK／やり直しの一言を、ドキュメントを読めるBotに渡します。学びは追記の提案として受け取り、自分で残すか決められます。</p>
    {loading ? <LoadingRows label="設定を確認しています…" rows={1} /> : unavailable ? <div className="space-y-3"><p role="status" className="text-sm text-text-secondary">準備中です。設定内容は変更していません。</p><button type="button" className="action-secondary" onClick={retry}>設定を再取得</button></div> : saved ? <>
      <ReferencePicker key="style" owner={owner} kind="page" label="スタイルノート" value={style} disabled={busy} onChange={v => { setStyle(v); setNotice(null) }} />
      <ReferencePicker key="metrics" owner={owner} kind="sheet" label="数字の元（任意）" value={metrics} disabled={busy} onChange={v => { setMetrics(v); setNotice(null) }} />
      <Link href="/documents/new" className="inline-flex min-h-11 items-center text-sm text-brand underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40">新しいページで「スタイルノート」テンプレートを使う</Link>
      <button aria-busy={busy} type="button" className="action-primary w-full" disabled={busy || !changed} onClick={() => void save()}><ActionLabel busy={busy} pendingText="保存中…">読ませるものを保存</ActionLabel></button>
    </> : null}
    {error && <div role="alert" className="space-y-3 text-sm leading-6"><p>{error}</p>{!saved && <button type="button" className="action-secondary" onClick={retry}>設定を再取得</button>}</div>}
    {notice && <p role="status" className="text-sm leading-6">{notice}</p>}
  </section>
}
function ReferencePicker({ owner, kind, label, value, disabled, onChange }: {
  owner: string; kind: "page" | "sheet"; label: string; value: StyleReference | null; disabled: boolean; onChange: (v: StyleReference | null) => void
}) {
  const name = useId(), [open, setOpen] = useState(false), [query, setQuery] = useState("")
  const [items, setItems] = useState<StyleReference[]>([]), [cursor, setCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(false), [error, setError] = useState(false), [searched, setSearched] = useState(false)
  const active = useRef(true), sequence = useRef(0), inFlight = useRef(false), search = useRef(""), failedPage = useRef<string | undefined>(undefined)
  useEffect(() => { active.current = true; return () => { active.current = false } }, [])
  async function load(after?: string) {
    if (inFlight.current) return
    inFlight.current = true; failedPage.current = after; const request = ++sequence.current
    const q = after ? search.current : query.trim()
    setLoading(true); setError(false)
    try {
      const data = await fetchDocumentPage({ q, closed: "include", limit: 20, ...(after ? { cursor: after } : {}) }, owner)
      if (!active.current || sequence.current !== request) return
      const next = data.documents.filter(d => (d.content_format ?? "page") === kind).map(d => ({ id: d.id, title: d.title }))
      setItems(old => after ? [...old, ...next.filter(d => !old.some(o => o.id === d.id))] : next)
      setCursor(data.next_cursor ?? null); search.current = q; setSearched(true)
    } catch { if (active.current && sequence.current === request) setError(true) }
    finally { inFlight.current = false; if (active.current && sequence.current === request) setLoading(false) }
  }
  return <div className="min-w-0 space-y-3 border-t border-border-default pt-4">
    <h3 className="text-sm font-semibold">{label}</h3>
    {value ? <Link href={`/documents/${value.id}`} className="flex min-h-11 items-center break-all text-sm text-brand underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40">{value.title}</Link> : <p className="text-sm text-text-secondary">未設定</p>}
    <div className="flex flex-wrap gap-2">
      <button type="button" disabled={disabled} className="action-secondary" aria-expanded={open} onClick={() => { setOpen(v => !v); if (!open && !searched) void load() }}>{open ? "選択を閉じる" : `${kind === "page" ? "ページ" : "シート"}を選ぶ`}</button>
      {value && <button type="button" disabled={disabled} className="action-danger" onClick={() => onChange(null)} aria-label={`${label}の選択を解除`}>解除</button>}
    </div>
    {open && <div className="space-y-3">
      <form onSubmit={e => { e.preventDefault(); void load() }} className="space-y-2">
        <label htmlFor={name} className="text-sm text-text-secondary">タイトルで探す</label>
        <input id={name} value={query} onChange={e => setQuery(e.target.value)} className={field} disabled={disabled || loading} maxLength={200} />
        <button type="submit" disabled={disabled || loading} className="action-secondary">検索する</button>
      </form>
      <fieldset disabled={disabled || loading} className="max-h-72 space-y-1 overflow-y-auto" aria-label={`${label}の候補`}>
        {items.map(item => <label key={item.id} className="flex min-h-11 cursor-pointer items-start gap-3 rounded-lg p-3 text-sm hover:bg-hover"><input type="radio" name={`${name}-choice`} checked={value?.id === item.id} onChange={() => onChange(item)} className="mt-1 shrink-0 accent-brand" /><span className="min-w-0 break-all">{item.title}</span></label>)}
      </fieldset>
      {loading && <LoadingRows label="候補を読み込み中…" rows={1} />}
      {!loading && searched && items.length === 0 && <p className="text-sm text-text-secondary">このページに選べる{kind === "page" ? "ページ" : "シート"}はありません。{cursor ? "続きも確認できます。" : "タイトルを変えて探してください。"}</p>}
      {error && <div role="alert" className="space-y-2 text-sm"><p>候補を取得できませんでした。</p><button type="button" className="action-secondary" disabled={disabled || loading} onClick={() => void load(failedPage.current)}><RetryLabel /></button></div>}
      {cursor && <button type="button" className="action-secondary" disabled={disabled || loading} onClick={() => void load(cursor)}>次のドキュメントを表示</button>}
    </div>}
  </div>
}

export function SetStyleNoteAction({ owner, documentId, className, onNotice }: { owner: string; documentId: string; className: string; onNotice: (message: string) => void }) {
  return isBotStyleNoteEnabled() ? <StyleNoteAction key={`${owner}:${documentId}`} owner={owner} documentId={documentId} className={className} onNotice={onNotice} /> : null
}
function StyleNoteAction({ owner, documentId, className, onNotice }: { owner: string; documentId: string; className: string; onNotice: (message: string) => void }) {
  const [busy, setBusy] = useState(false)
  const alive = useRef(true), saving = useRef(false)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  async function save() {
    if (saving.current) return
    saving.current = true; setBusy(true)
    try {
      await saveBotStyleSettings(owner, { style_document_id: documentId })
      if (alive.current) onNotice("スタイルノートに設定しました。")
    } catch (e) { if (alive.current) onNotice(preparing(e) ? "準備中です。設定は変更していません。" : "設定を確認できませんでした。Bot接続の設定から確認してください。") }
    finally { saving.current = false; if (alive.current) setBusy(false) }
  }
  return <button aria-busy={busy} type="button" className={className} disabled={busy} onClick={() => void save()}><ActionLabel busy={busy} pendingText="設定中…">Botのスタイルノートにする</ActionLabel></button>
}
