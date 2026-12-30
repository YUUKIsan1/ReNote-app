"use client"

import { isPostsEnabled } from "@/lib/launch-flags"
import { LoadingRows } from "@/components/common/LoadingRows"
import { RetryLabel } from "@/components/common/ActionFeedback"
import { useEffect, useState } from "react"
import { Check, FileText, PlusCircle, X } from "lucide-react"
import { apiFetchForOwner } from "@/lib/api/client"
import { MAX_REFERENCE_DOCUMENTS, type InstructionReference } from "../../../../shared/bot-references.ts"

type DocumentChoice = InstructionReference & { projectName?: string }
type Candidate = InstructionReference & { project?: { name?: string | null } | null; protection_enabled?: boolean; locked?: boolean; closed_at?: string | null; content_format?: string }
export type ReferenceSelection = { references: DocumentChoice[]; onChange: (references: DocumentChoice[]) => void }

export function BotReferencePicker({ owner, references, onChange, disabled, sourceDocumentId }: ReferenceSelection & { owner: string; disabled: boolean; sourceDocumentId?: string }) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")
  const [retry, setRetry] = useState(0)
  const [page, setPage] = useState({ key: "", items: [] as DocumentChoice[], error: false })
  const key = `${owner}:${sourceDocumentId ?? ""}:${query}:${retry}`
  const atLimit = references.length >= MAX_REFERENCE_DOCUMENTS
  useEffect(() => {
    if (!open) return
    let active = true
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 15000)
    const timer = setTimeout(() => {
      const params = new URLSearchParams({ limit: "20" })
      if (!isPostsEnabled()) params.set("document_kind", "knowledge")
      if (query.trim()) params.set("q", query.trim())
      void apiFetchForOwner<{ documents: Candidate[] }>(`/api/v1/documents?${params}`, owner, { cache: "no-store", signal: controller.signal }).then(result => {
        if (!active) return
        const items = result.documents
          .filter(item => /^[1-9]\d*$/.test(String(item.id)) && String(item.id) !== sourceDocumentId &&
            !item.protection_enabled && !item.locked && !item.closed_at && (item.content_format ?? "page") === "page")
          .map(item => ({
            id: String(item.id), title: item.title || "無題",
            projectName: item.project ? item.project.name?.trim() || "名称未設定のプロジェクト" : "プロジェクト未所属",
          }))
        setPage({ key, items, error: false })
      }).catch(() => { if (active) setPage({ key, items: [], error: true }) })
    }, 250)
    return () => { active = false; clearTimeout(timer); clearTimeout(timeout); controller.abort() }
  }, [open, owner, query, retry, key, sourceDocumentId])

  function choose(item: DocumentChoice, checked: boolean) {
    if (disabled) return
    if (!checked) onChange(references.filter(reference => reference.id !== item.id))
    else if (!atLimit && !references.some(reference => reference.id === item.id)) {
      onChange([...references, item])
    }
  }
  return <div className="space-y-3">
    {references.map(item => <div className="flex min-w-0 items-center gap-3 rounded-xl border border-border-default bg-card p-3" key={item.id}>
      <FileText aria-hidden className="h-5 w-5 shrink-0 text-brand" />
      <div className="min-w-0 flex-1"><p className="break-words text-sm font-medium text-text-primary">{item.title}</p><p className="break-words text-xs leading-5 text-text-secondary">{item.projectName}</p></div>
      <Check aria-hidden className="h-4 w-4 shrink-0 text-brand" />
      <button type="button" aria-label={`資料「${item.title}」を外す`} disabled={disabled} onClick={() => choose(item, false)} className="action-icon min-h-11 min-w-11"><X aria-hidden className="h-4 w-4" /></button>
    </div>)}
    <button type="button" aria-expanded={open} disabled={disabled} onClick={() => { setOpen(!open); if (!open) setRetry(value => value + 1) }} className="action-secondary w-full"><PlusCircle aria-hidden className="h-4 w-4" />{open ? "資料の選択を閉じる" : "資料を追加・連携する"}</button>
    {open && <fieldset disabled={disabled} className="min-w-0 space-y-3 rounded-xl border border-border-default bg-card p-3">
      <legend className="px-1 text-sm font-medium text-text-primary">追加する資料</legend>
      <label className="grid gap-2 text-sm text-text-secondary">資料をタイトルで探す<input type="search" maxLength={200} value={query} onChange={event => setQuery(event.target.value)} className="min-h-11 w-full min-w-0 rounded-lg border border-border-default bg-primary px-3 text-base text-text-primary outline-none focus-visible:ring-2 focus-visible:ring-brand/40" /></label>
      {page.key !== key ? <LoadingRows label="資料を読み込んでいます…" /> : page.error ? <div role="alert" className="space-y-2"><p className="text-sm text-text-secondary">資料を取得できませんでした。</p><button className="action-secondary" type="button" onClick={() => setRetry(current => current + 1)}><RetryLabel /></button></div> : <div className="max-h-64 space-y-1 overflow-y-auto">
        {page.items.map(item => {
          const checked = references.some(reference => reference.id === item.id)
          return <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-2 py-2 text-sm text-text-primary hover:bg-hover has-disabled:cursor-not-allowed has-disabled:opacity-50" key={item.id}>
            <input type="checkbox" className="h-4 w-4 shrink-0 accent-brand" checked={checked} disabled={atLimit && !checked} onChange={event => choose(item, event.target.checked)} />
            <span className="min-w-0 break-words">
              <span className="block">{item.title}</span>
              <span className="block text-xs leading-5 text-text-secondary">{item.projectName}</span>
            </span>
          </label>
        })}
        {!page.items.length && <p className="text-sm text-text-secondary">追加できる資料がありません。タイトルを変えて探せます。</p>}
      </div>}
      <p className="text-xs leading-5 text-text-secondary">選んだ資料のタイトルとリンクを渡します。追加は最大{MAX_REFERENCE_DOCUMENTS}件です。保護中の資料は選べません。</p>
    </fieldset>}
  </div>
}
