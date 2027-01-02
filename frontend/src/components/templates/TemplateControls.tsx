"use client"

import { useId, useState } from "react"
import { Copy } from "lucide-react"
import { changeVisibility, deleteTemplate, unlistTemplate, type ManagedTemplate, type TemplateSummary } from "@/lib/api/project-templates"

export function TemplateControls(props: {
  template: TemplateSummary
  onChange: (next: ManagedTemplate | null) => void
} & ({ projectId: string } | { owner: string })) {
  const { template, onChange } = props
  const attached = "projectId" in props
  const target = attached
    ? { projectId: props.projectId }
    : { owner: props.owner, slug: template.public_slug }
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState("")
  const stopHintId = useId()
  const showStopHint = !attached && template.is_published
  const url = new URL(`/t/${template.public_slug}`, window.location.origin).href

  async function perform(action: "copy" | "delete" | "toggle" | "unlist") {
    setBusy(true)
    setMessage("")
    try {
      if (action === "copy") {
        await navigator.clipboard.writeText(url)
        setMessage("リンクをコピーしました")
      } else if (action === "unlist") {
        if (attached) {
          onChange(await unlistTemplate(props.projectId))
          setMessage("ギャラリーから外しました。共有リンクは引き続き使えます。")
        }
      } else if (action === "delete") {
        await deleteTemplate(target)
        onChange(null)
      } else {
        onChange(await changeVisibility(target, !template.is_published))
      }
    } catch {
      setMessage(action === "copy" ? "リンクを選択してコピーしてください" :
        action === "toggle" && !template.is_published ? "公開できる内容が残っているか確認してください。" :
        "操作を完了できませんでした。もう一度お試しください。")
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
    {attached && <button type="button" disabled={busy} className="action-secondary w-full" onClick={() => perform("copy")}>
      <Copy aria-hidden size={16} />リンクをコピー
    </button>}
    {attached && template.is_published && template.is_listed && !confirm && (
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
      {attached && !template.is_published && <p>再開するとリンク限定になります。リンクを知る人は誰でも保存済みの内容を閲覧できます。</p>}
      {showStopHint && <p id={stopHintId} className="leading-6 text-text-secondary">停止すると、この画面からは公開を再開できません。</p>}
      <div className="flex flex-wrap gap-2">
        {(template.is_published || attached) && <button type="button" aria-describedby={showStopHint ? stopHintId : undefined}
          disabled={busy} className="action-secondary grow" onClick={() => perform("toggle")}>
          {template.is_published ? "公開を停止" : "公開を再開"}
        </button>}
        <button type="button" disabled={busy} className="action-danger grow" onClick={() => setConfirm(true)}>テンプレートを削除</button>
      </div>
    </>}
    {message && <p role="status">{message}</p>}
  </section>
}
