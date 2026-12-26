"use client"

import { useEffect, useState } from "react"
import { readFreshBrowserSessionUserId } from "@/lib/api/client"
import { queuePatch, readViews, viewKinds, type Kind, type RecordData } from "@/lib/pwa/offline-views"
import { flushUserOutbox, notifyOutboxChanged, OUTBOX_CHANGED_EVENT } from "@/lib/pwa/outbox-sync"
import { createSupabaseBrowserClient } from "@/lib/supabase/client"
import { STANDARD_STATUSES, TASK_STATUS_LABELS } from "@/lib/tasks/standard-statuses"
import type { TaskStatus } from "@/types/task"

const labels = { memos: "メモ", tasks: "タスク", journal_entries: "ジャーナル", documents: "ドキュメント" }
type Section = Awaited<ReturnType<typeof readViews>> & { kind: Kind }

export function OfflineLibrary() {
  const [library, setLibrary] = useState<{ owner: string; sections: Section[] }>()
  const [selected, setSelected] = useState<Kind>()
  useEffect(() => {
    let generation = 0
    const load = async () => {
      const current = ++generation
      const owner = await readFreshBrowserSessionUserId()
      if (!owner || generation !== current) return
      const sections = await Promise.all(viewKinds.map(async kind => ({ kind, ...await readViews(owner, kind) })))
      if (await readFreshBrowserSessionUserId() === owner && generation === current) {
        setLibrary({ owner, sections: sections.filter(s => s.results.length) })
      }
    }
    const reload = () => void load().catch(() => {})
    reload()
    window.addEventListener(OUTBOX_CHANGED_EVENT, reload)
    const { data } = createSupabaseBrowserClient().auth.onAuthStateChange((event) => {
      if (event === "SIGNED_OUT" || event === "SIGNED_IN") {
        generation++
        setLibrary(undefined)
        setSelected(undefined)
        if (event === "SIGNED_IN") reload()
      }
    })
    return () => {
      generation++
      window.removeEventListener(OUTBOX_CHANGED_EVENT, reload)
      data.subscription.unsubscribe()
    }
  }, [])
  if (!library?.sections.length) return null
  const section = library.sections.find(s => s.kind === selected) ?? library.sections[0]
  return (
    <section className="w-full min-w-0 space-y-3 text-sm" aria-label="端末で読み返す">
      <div className="grid grid-cols-2 gap-2">
        {library.sections.map(({ kind, results }) => (
          <button type="button" key={kind} aria-pressed={kind === section.kind} onClick={() => setSelected(kind)}
            className="min-h-11 rounded-lg border border-border-default bg-card text-xs aria-pressed:border-brand aria-pressed:text-brand">
            {labels[kind]} ({results.length})
          </button>
        ))}
      </div>
      {section.savedAt > 0 && <p className="text-xs text-text-secondary">最終読み込み {new Date(section.savedAt).toLocaleString("ja-JP")}</p>}
      {section.results.map(row => (
        <OfflineItem key={library.owner + section.kind + row.id} owner={library.owner} kind={section.kind} row={row} />
      ))}
    </section>
  )
}

function OfflineItem({ owner, kind, row }: { owner: string; kind: Kind; row: RecordData }) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(false)
  const body = String(row.body ?? row.excerpt ?? row.memo_text ?? row.description ?? "")
  const title = String(row.protection_label || row.title || row.entry_date || body.slice(0, 48))
  const task = kind === "tasks"
  const edit = task ? !row.id.startsWith("pending-")
    : kind === "documents" && !row.locked && !!row.updated_at && typeof row.body === "string"

  async function save(form: HTMLFormElement) {
    if (!edit || saving) return
    setSaving(true)
    setError(false)
    const value = String(new FormData(form).get("value"))
    try {
      if (await readFreshBrowserSessionUserId() !== owner) return
      const data = task ? { status: value } : { document: { excerpt: value, expected_updated_at: row.updated_at } }
      const before = task ? { status: String(row.status), status_option: row.status_option as { id: string } | null } : undefined
      await queuePatch(owner, {
        path: task ? `/api/v1/tasks/${row.id}/transition` : `/api/v1/documents/${row.id}`,
        method: "PATCH", body: JSON.stringify(data), idempotencyKey: crypto.randomUUID(),
      }, before)
      notifyOutboxChanged()
      if (navigator.onLine) void flushUserOutbox()
    } catch {
      setError(true)
    } finally {
      setSaving(false)
    }
  }
  return (
    <details className="rounded-lg border border-border-default bg-card px-3">
      <summary className="min-h-11 cursor-pointer break-all py-3 font-semibold">
        {title} {task && TASK_STATUS_LABELS[row.status as TaskStatus]}
        {!!row.offline_pending && <span className="ml-1 text-xs text-status-pending">送信待ち</span>}
      </summary>
      {row.locked ? <p className="pb-3 text-text-secondary">保護中です。オンラインで認証してください。</p>
        : (!edit || task) && <p className="whitespace-pre-wrap break-all pb-3">{body}</p>}
      {edit && (
        <form className="space-y-2 pb-3" onSubmit={e => { e.preventDefault(); void save(e.currentTarget) }}>
          {task ? (
            <select name="value" aria-label="状態" defaultValue={String(row.status)} className="min-h-11 w-full rounded-lg bg-secondary px-2">
              {STANDARD_STATUSES.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
            </select>
          ) : <textarea name="value" aria-label="本文" defaultValue={body} rows={7} className="w-full rounded-lg bg-secondary p-2" />}
          <button type="submit" className="action-primary min-h-11" disabled={saving}>保存</button>
          {error && <p role="alert">保存できません。送信待ちの内容を確認してください。</p>}
        </form>
      )}
    </details>
  )
}
