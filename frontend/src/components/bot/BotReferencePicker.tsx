"use client"

import { useEffect, useState } from "react"
import { Check, FileText, PlusCircle, X } from "lucide-react"
import { apiFetchForOwner } from "@/lib/api/client"
import { appendInstruction, instructionReferences, referenceLine, removeReference, type InstructionReference } from "@/lib/bot/composer"

type DocumentChoice = InstructionReference & { project?: { name?: string | null } | null }

export function BotReferencePicker({ owner, value, onChange, disabled, limit, countCharacters, sourceDocumentId }: { owner: string; value: string; onChange: (value: string) => void; disabled: boolean; limit: number; countCharacters?: (value: string) => number; sourceDocumentId?: string }) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")
  const [retry, setRetry] = useState(0)
  const [message, setMessage] = useState("")
  const [page, setPage] = useState({ key: "", items: [] as DocumentChoice[], error: false })
  const key = `${owner}:${query}:${retry}`
  const references = instructionReferences(value)
  useEffect(() => {
    if (!open) return
    let active = true
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 15000)
    const timer = setTimeout(() => {
      const params = new URLSearchParams({ limit: "20" })
      if (query.trim()) params.set("q", query.trim())
      void apiFetchForOwner<{ documents: DocumentChoice[] }>(`/api/v1/documents?${params}`, owner, { cache: "no-store", signal: controller.signal }).then(result => {
        if (!active) return
        setPage({ key, items: result.documents.filter(item => /^[1-9]\d*$/.test(String(item.id))).map(item => ({ id: String(item.id), title: item.title || "無題", project: item.project })), error: false })
      }).catch(() => { if (active) setPage({ key, items: [], error: true }) })
    }, 250)
    return () => { active = false; clearTimeout(timer); clearTimeout(timeout); controller.abort() }
  }, [open, owner, query, retry, key])

  function choose(item: InstructionReference, checked: boolean) {
    if (disabled) return
    const next = checked ? appendInstruction(value, referenceLine(item), limit, countCharacters) : removeReference(value, item.id)
    if (next === null) { setMessage(`資料のリンクを追加すると${limit.toLocaleString("ja-JP")}文字を超えます。入力を短くしてください。`); return }
    setMessage(""); onChange(next)
  }
  return <div className="space-y-3">
    {references.map(item => <div className="flex min-w-0 items-center gap-3 rounded-xl border border-border-default bg-card p-3" key={item.id}>
      <FileText aria-hidden className="h-5 w-5 shrink-0 text-brand" />
      <div className="min-w-0 flex-1"><p className="break-words text-sm font-medium text-text-primary">{item.title}</p><p className="text-xs leading-5 text-text-secondary">タイトルとリンクを指示欄に追加済み</p></div>
      <Check aria-hidden className="h-4 w-4 shrink-0 text-brand" />
      <button type="button" aria-label={`資料「${item.title}」を外す`} disabled={disabled} onClick={() => choose(item, false)} className="grid h-11 w-11 shrink-0 place-items-center rounded-lg text-text-secondary outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-brand/40 disabled:opacity-50"><X aria-hidden className="h-4 w-4" /></button>
    </div>)}
    <button type="button" aria-expanded={open} disabled={disabled} onClick={() => setOpen(current => !current)} className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-border-default bg-card px-3 py-3 text-sm text-text-secondary outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-brand/40 disabled:opacity-50"><PlusCircle aria-hidden className="h-4 w-4" />{open ? "資料の選択を閉じる" : "資料を追加・連携する"}</button>
    {open && <fieldset disabled={disabled} className="min-w-0 space-y-3 rounded-xl border border-border-default bg-card p-3">
      <legend className="px-1 text-sm font-medium text-text-primary">追加する資料</legend>
      <label className="grid gap-2 text-sm text-text-secondary">資料をタイトルで探す<input type="search" maxLength={200} value={query} onChange={event => setQuery(event.target.value)} className="min-h-11 w-full min-w-0 rounded-lg border border-border-default bg-primary px-3 text-base text-text-primary outline-none focus-visible:ring-2 focus-visible:ring-brand/40" /></label>
      {page.key !== key ? <p role="status" className="text-sm text-text-secondary">資料を読み込んでいます…</p> : page.error ? <div role="alert" className="space-y-2"><p className="text-sm text-text-secondary">資料を取得できませんでした。</p><button className="min-h-11 rounded-lg border border-border-default px-3 text-sm text-text-primary" type="button" onClick={() => setRetry(current => current + 1)}>資料を再取得する</button></div> : <div className="max-h-64 space-y-1 overflow-y-auto">
        {page.items.filter(item => item.id !== sourceDocumentId).map(item => <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-2 py-2 text-sm text-text-primary hover:bg-hover" key={item.id}><input type="checkbox" className="h-4 w-4 shrink-0 accent-brand" checked={references.some(reference => reference.id === item.id)} onChange={event => choose(item, event.target.checked)} /><span className="min-w-0 break-words"><span className="block">{item.title}</span><span className="block text-xs leading-5 text-text-secondary">{item.project ? item.project.name?.trim() || "名称未設定のプロジェクト" : "プロジェクト未所属"}</span></span></label>)}
        {!page.items.some(item => item.id !== sourceDocumentId) && <p className="text-sm text-text-secondary">追加できる資料がありません。タイトルを変えて探せます。</p>}
      </div>}
      <p className="text-xs leading-5 text-text-secondary">候補は最大20件です。追加資料はタイトルとリンクを指示欄に入れます。本文は自動添付しません。Botが本文を読むには資料の読み取り権限が必要です。</p>
    </fieldset>}
    {message && <p role="alert" className="text-sm text-status-failed">{message}</p>}
  </div>
}
