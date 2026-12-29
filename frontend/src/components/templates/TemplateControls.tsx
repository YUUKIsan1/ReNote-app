"use client"

import { useState } from "react"
import { Copy } from "lucide-react"
import {
  changeVisibility, deleteTemplate, fetchDetachedTemplates, unlistTemplate, type DetachedTemplate, type ManagedTemplate,
} from "@/lib/api/project-templates"

export function TemplateControls({ template, projectId, onChange }: {
  template: DetachedTemplate
  projectId: string | null
  onChange: (next: ManagedTemplate | null) => void
}) {
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState("")
  const url = new URL(`/t/${template.public_slug}`, window.location.origin).href

  async function perform(action: "copy" | "delete" | "toggle" | "unlist") {
    setBusy(true)
    setMessage("")
    try {
      if (action === "copy") {
        await navigator.clipboard.writeText(url)
        setMessage("リンクをコピーしました")
      } else if (action === "unlist") {
        if (projectId) {
          onChange(await unlistTemplate(projectId))
          setMessage("ギャラリーから外しました。共有リンクは引き続き使えます。")
        }
      } else if (action === "delete") {
        await deleteTemplate(projectId, template.public_slug)
        onChange(null)
      } else {
        onChange(await changeVisibility(projectId, template.public_slug, !template.is_published))
      }
    } catch {
      setMessage(action === "copy" ? "リンクを選択してコピーしてください" :
        "操作できませんでした。公開できる内容が残っているか確認してください")
    } finally {
      setBusy(false)
    }
  }

  return <section className="space-y-3 rounded-xl border border-border-default bg-card p-4 text-sm">
    <div className="flex flex-wrap justify-between gap-2">
      <span className="font-semibold text-brand">{template.is_published ? template.is_listed ? "全体公開中" : "リンク限定" : "停止中"}</span>
      <span className="text-text-secondary">{template.clone_count} 回複製</span>
    </div>
    <p className="select-all [overflow-wrap:anywhere]">{url}</p>
    <button type="button" disabled={busy} className="action-secondary w-full" onClick={() => perform("copy")}>
      <Copy aria-hidden size={16} />リンクをコピー
    </button>
    {projectId && template.is_published && template.is_listed && !confirm && (
      <button className="action-secondary w-full" type="button" disabled={busy} onClick={() => perform("unlist")}>
        リンク限定に戻す
      </button>
    )}
    {confirm ? <>
      <p>テンプレートを削除しますか？ 共有リンクは使えなくなります。複製済みのProjectは残ります。</p>
      <div className="flex flex-wrap gap-2">
        <button className="action-secondary grow" type="button" disabled={busy} onClick={() => setConfirm(false)}>キャンセル</button>
        <button className="action-danger grow" type="button" disabled={busy} onClick={() => perform("delete")}>削除する</button>
      </div>
    </> : <>
      {!template.is_published && <p>再開するとリンク限定になります。リンクを知る人は誰でも保存済みの内容を閲覧できます。</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy} className="action-secondary grow" onClick={() => perform("toggle")}>
          {template.is_published ? "公開を停止" : "公開を再開"}
        </button>
        <button type="button" disabled={busy} className="action-danger grow" onClick={() => setConfirm(true)}>テンプレートを削除</button>
      </div>
    </>}
    {message && <p role="status">{message}</p>}
  </section>
}

// Source Projects can disappear while their share links remain active.
export function DetachedTemplates() {
  const [templates, setTemplates] = useState<DetachedTemplate[]>()
  const [error, setError] = useState(false)
  const [loading, setLoading] = useState(false)

  async function load() {
    if (loading) return
    setLoading(true)
    setError(false)
    try {
      setTemplates(await fetchDetachedTemplates())
    } catch {
      setError(true)
    } finally {
      setLoading(false)
    }
  }

  return <details className="mx-auto w-full max-w-[1120px] px-4 py-2 text-text-primary md:px-8"
    onToggle={event => { if (event.currentTarget.open) void load() }}>
    <summary className="min-h-12 cursor-pointer py-3 text-sm font-semibold">削除したProjectのテンプレート</summary>
    {loading ? <p role="status">確認しています…</p> : error ? (
      <p role="alert">テンプレートを確認できませんでした。閉じてもう一度お試しください。</p>
    ) : templates?.length === 0 ? <p className="text-sm text-text-muted">対象のテンプレートはありません</p> :
      templates?.map(item => <div className="mb-4 max-w-xl" key={item.public_slug}>
        <h3 className="mb-2 font-semibold [overflow-wrap:anywhere]">{item.title}</h3>
        <TemplateControls projectId={null} template={item} onChange={next => setTemplates(current =>
          current?.flatMap(row => row.public_slug === item.public_slug ? next ? [next] : [] : [row]))} />
      </div>)}
  </details>
}
