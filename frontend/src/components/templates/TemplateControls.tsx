"use client"

import { useState } from "react"
import { Copy } from "lucide-react"
import { changeVisibility, deleteTemplate, type ManagedTemplate } from "@/lib/api/project-templates"

export function TemplateControls({ template, projectId, onChange }: {
  template: ManagedTemplate
  projectId: string
  onChange: (next: ManagedTemplate | null) => void
}) {
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState("")
  const url = new URL(`/t/${template.public_slug}`, window.location.origin).href

  async function perform(action: "copy" | "delete" | "toggle") {
    setBusy(true)
    setMessage("")
    try {
      if (action === "copy") {
        await navigator.clipboard.writeText(url)
        setMessage("リンクをコピーしました")
      } else if (action === "delete") {
        await deleteTemplate(projectId)
        onChange(null)
      } else {
        onChange(await changeVisibility(projectId, !template.is_published))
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
      <span className="font-semibold text-brand">{template.is_published ? "公開中" : "停止中"}</span>
      <span className="text-text-secondary">{template.clone_count} 回複製</span>
    </div>
    <p className="select-all [overflow-wrap:anywhere]">{url}</p>
    <button type="button" disabled={busy} className="action-secondary w-full" onClick={() => perform("copy")}>
      <Copy aria-hidden size={16} />リンクをコピー
    </button>
    {confirm ? <>
      <p>テンプレートを削除しますか？ 共有リンクは使えなくなります。複製済みのProjectは残ります。</p>
      <div className="flex flex-wrap gap-2">
        <button className="action-secondary grow" type="button" disabled={busy} onClick={() => setConfirm(false)}>キャンセル</button>
        <button className="action-danger grow" type="button" disabled={busy} onClick={() => perform("delete")}>削除する</button>
      </div>
    </> : <>
      {!template.is_published && <p>公開を再開すると、リンクを知っている人は誰でも保存済みの内容を見られます。</p>}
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
