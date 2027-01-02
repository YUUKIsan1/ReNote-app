"use client"

import { isPostsEnabled } from "@/lib/launch-flags"
import { useEffect, useRef, useState } from "react"
import { ArrowLeft, X } from "lucide-react"
import { ApiException } from "@/lib/api/client"
import {
  fetchCandidates, previewTemplate, publishTemplate,
  type Candidates, type ManagedTemplate, type Selection, type TemplatePreview,
} from "@/lib/api/project-templates"
import { TemplateContent } from "./TemplateContent"
import { TemplateControls } from "./TemplateControls"

const inputClass = "mt-1 min-h-12 w-full rounded-lg border border-border-default bg-card px-3 py-2 text-base text-text-primary"
const reasons = {
  protected: "暗号化保護中のため含められません",
  sheet: "シート形式は含められません",
  post: "Post は含められません",
}

export function TemplateEditor({ projectId, name, close }: { projectId: string; name: string; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [data, setData] = useState<Candidates>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const element = dialog.current!
    element.showModal()
    let active = true
    fetchCandidates(projectId).then(result => { if (active) setData(result) })
      .catch(() => { if (active) setFailed(true) })
    return () => {
      active = false
      element.close()
    }
  }, [projectId])
  return (
    <dialog ref={dialog} aria-label="テンプレートとして公開" onCancel={close}
      className="m-auto max-h-[94dvh] w-[calc(100%-1rem)] max-w-xl overflow-y-auto overscroll-contain rounded-xl border border-border-default bg-primary text-left text-text-primary backdrop:bg-primary/80">
      <div className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-border-default bg-primary px-4 py-2">
        <h2 className="font-semibold">テンプレートとして公開</h2>
        <button className="action-icon size-11" type="button" aria-label="閉じる" onClick={close}><X size={18} /></button>
      </div>
      <div className="p-4">
        {data ? <Editor data={data} projectId={projectId} name={name} toTop={() => dialog.current?.scrollTo(0, 0)} />
          : <p role="status">{failed ? "現在テンプレートを取得できません" : "項目を取得しています…"}</p>}
      </div>
    </dialog>
  )
}

function Editor({ data, projectId, name, toTop }: { data: Candidates; projectId: string; name: string; toTop: () => void }) {
  // 保護した投稿は除外理由が protected になるため、種別も確認する。
  const documents = isPostsEnabled()
    ? data.documents
    : data.documents.filter(doc => doc.document_kind !== "post" && doc.ineligible_reason !== "post")
  const [saved, setSaved] = useState(data.template)
  const [editing, setEditing] = useState(!data.template)
  const [selection, setSelection] = useState<Selection>(() => ({
    is_listed: saved?.is_listed === true,
    title: saved?.title ?? name, description: saved?.description ?? "", category: saved?.category ?? "",
    tags: saved?.tags ?? [], ai_prompts: saved?.snapshot.ai_prompts ?? [],
    task_ids: data.tasks.filter(task => !saved || task.selected).map(task => task.id),
    document_ids: saved ? documents
      .filter(doc => doc.eligible && doc.selected_position != null)
      .sort((a, b) => a.selected_position! - b.selected_position!)
      .map(doc => doc.id) : [],
  }))
  const [missingSelection, setMissingSelection] = useState(() => !!saved && (
    selection.task_ids.length < saved.snapshot.tasks.length ||
    selection.document_ids.length < saved.snapshot.documents.length
  ))
  const [tags, setTags] = useState(selection.tags.join(", "))
  const [preview, setPreview] = useState<TemplatePreview>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [confirmed, setConfirmed] = useState(false)

  function update(patch: Partial<Selection>) { setSelection(current => ({ ...current, ...patch })) }
  function changeSaved(next: ManagedTemplate | null) {
    setSaved(next)
    update({ is_listed: next?.is_listed === true })
    setEditing(!next)
    setConfirmed(false)
    setPreview(undefined)
    toTop()
  }
  async function proceed() {
    if (busy) return
    setBusy(true)
    setError("")
    try {
      const input = { ...selection, tags: tags.split(/[,、]/).map(tag => tag.trim()).filter(Boolean) }
      if (preview && confirmed) {
        changeSaved(await publishTemplate(projectId, input, preview.version))
        setMissingSelection(false)
      } else {
        const checked = await previewTemplate(projectId, input)
        if (input.is_listed !== (checked.is_listed === true)) {
          setError("公開範囲を確認できませんでした。もう一度お試しください。")
          return
        }
        setPreview(checked)
        setConfirmed(false)
        toTop()
      }
    } catch (cause) {
      setError(cause instanceof ApiException ? cause.message : "処理できませんでした。もう一度お試しください")
    } finally {
      setBusy(false)
    }
  }

  if (!editing && saved) return <div className="space-y-4">
    <h3 className="text-xl font-semibold [overflow-wrap:anywhere]">{saved.title}</h3>
    <TemplateControls projectId={projectId} template={saved} onChange={changeSaved} />
    <p className="text-sm leading-6 text-text-secondary">元のProjectを編集しても、公開内容は変わりません。暗号化保護したドキュメントは自動で除外されます。</p>
    <details>
      <summary className="min-h-12 cursor-pointer py-3">保存済みの内容を確認</summary>
      <TemplateContent template={saved} />
    </details>
    <button type="button" className="action-primary w-full" onClick={() => { setEditing(true); toTop() }}>公開範囲・内容を変更</button>
  </div>

  function check(group: "task_ids" | "document_ids", id: string, checked: boolean) {
    update({ [group]: checked ? [...selection[group], id] : selection[group].filter(value => value !== id) })
  }

  return <div className="space-y-5">
    {preview ? <>
      <button className="action-secondary" type="button" disabled={busy} onClick={() => { setPreview(undefined); setError(""); toTop() }}>
        <ArrowLeft size={16} aria-hidden />選択に戻る
      </button>
      <TemplateContent template={{ ...preview, clone_count: saved?.clone_count ?? 0 }} />
      <label className="flex min-h-12 cursor-pointer items-start gap-3 rounded-lg bg-brand-muted p-4 text-sm leading-6">
        <input className="mt-1 size-5 shrink-0 accent-brand" type="checkbox" checked={confirmed}
          onChange={event => setConfirmed(event.target.checked)} />
        {preview.is_listed
          ? "作成者名とともにギャラリーに全体公開します。リンクを知る人は誰でも内容を閲覧できます。"
          : "リンク限定で公開します。リンクを知る人は誰でも内容を閲覧できます。"}
      </label>
    </> : <>
      <p className="text-sm leading-6 text-text-secondary">
        {saved ? "前回選んだ項目のうち、今も公開できるものを選択しています。再公開すると同じリンクの内容が置き換わります。" :
          "公開した時点の内容を保存します。元のProjectを編集しても、公開内容は変わりません。"}
      </p>
      {saved && missingSelection && <p role="status" className="rounded-lg bg-brand-muted p-3 text-sm leading-6">
        前回の選択を一部復元できませんでした。公開するタスクとドキュメントを確認してください。
      </p>}
      <fieldset className="min-w-0 space-y-2" disabled={busy}>
        <legend className="text-sm font-semibold">公開範囲</legend>
        {([
          ["link", "リンク限定", "リンクを知る人が閲覧できます。ギャラリーには表示されません。"],
          ["gallery", "全体公開", "無料ギャラリーに掲載します。ReNoteの全ユーザーが探して複製できます。"],
        ] as const).map(([value, label, help]) => {
          const selected = selection.is_listed === (value === "gallery")
          return <label key={value} className={'flex min-h-12 cursor-pointer items-start gap-3 rounded-xl border p-3 ' +
            (selected ? "border-brand bg-brand-muted" : "border-border-default bg-card hover:bg-hover")}>
            <input type="radio" name="visibility" value={value} checked={selected} className="mt-0.5 size-5 shrink-0 accent-brand"
              onChange={() => update({ is_listed: value === "gallery" })} />
            <span className="text-sm font-semibold">{label}
              <span className="mt-1 block text-xs font-normal leading-5 text-text-secondary">{help}</span>
            </span>
          </label>
        })}
      </fieldset>
      <label className="block text-sm">テンプレート名
        <input className={inputClass} value={selection.title} maxLength={80} onChange={e => update({ title: e.target.value })} />
      </label>
      <label className="block text-sm">説明
        <textarea className={inputClass} value={selection.description} maxLength={500} rows={3} onChange={e => update({ description: e.target.value })} />
      </label>
      <label className="block text-sm">カテゴリ（任意）
        <input className={inputClass} value={selection.category ?? ""} maxLength={40} onChange={e => update({ category: e.target.value })} />
      </label>
      <label className="block text-sm">タグ（任意・カンマ区切りで5個まで）
        <input className={inputClass} value={tags} onChange={e => setTags(e.target.value)} />
      </label>
      <fieldset className="min-w-0">
        <legend className="font-semibold">含めるタスク（{selection.task_ids.length}/50）</legend>
        {data.tasks.length === 0 && <p className="mt-2 text-sm text-text-muted">タスクはありません</p>}
        {data.tasks.length > 0 && <button type="button" className="action-secondary mt-2"
          onClick={() => update({ task_ids: selection.task_ids.length ? [] : data.tasks.map(t => t.id) })}>
          {selection.task_ids.length ? "すべて外す" : "すべて選択"}
        </button>}
        {data.tasks.map(task => <label className="flex min-h-12 cursor-pointer items-center gap-3 border-b border-border-default py-2 [overflow-wrap:anywhere]" key={task.id}>
          <input type="checkbox" className="size-5 shrink-0 accent-brand" checked={selection.task_ids.includes(task.id)}
            onChange={e => check("task_ids", task.id, e.target.checked)} />
          {task.title}
        </label>)}
      </fieldset>
      <fieldset className="min-w-0">
        <legend className="font-semibold">含めるドキュメント（{selection.document_ids.length}/20）</legend>
        {documents.length === 0 && <p className="mt-2 text-sm text-text-muted">ドキュメントはありません</p>}
        {documents.map(doc => <label className="flex min-h-12 items-center gap-3 border-b border-border-default py-2 [overflow-wrap:anywhere]" key={doc.id}>
          <input type="checkbox" className="size-5 shrink-0 accent-brand" disabled={!doc.eligible}
            checked={selection.document_ids.includes(doc.id)} onChange={e => check("document_ids", doc.id, e.target.checked)} />
          <span>{doc.title || "無題"}
            {doc.ineligible_reason && <span className="block text-xs leading-5 text-text-secondary">{reasons[doc.ineligible_reason]}</span>}
          </span>
        </label>)}
      </fieldset>
      <section className="space-y-3">
        <h3 className="font-semibold">AI依頼の型（任意）</h3>
        {selection.ai_prompts.map((item, i) => <div key={i} className="space-y-2 rounded-lg border border-border-default p-3">
          <label className="block text-sm">依頼名
            <input className={inputClass} maxLength={60} value={item.title}
              onChange={e => update({ ai_prompts: selection.ai_prompts.map((row,j) => i === j ? { ...row, title: e.target.value } : row) })} />
          </label>
          <label className="block text-sm">プロンプト
            <textarea className={inputClass} maxLength={2000} rows={4} value={item.prompt}
              onChange={e => update({ ai_prompts: selection.ai_prompts.map((row,j) => i === j ? { ...row, prompt: e.target.value } : row) })} />
          </label>
          <button type="button" className="action-danger" onClick={() => update({ ai_prompts: selection.ai_prompts.filter((_,j) => i !== j) })}>この依頼を削除</button>
        </div>)}
        <button className="action-secondary w-full" type="button" disabled={selection.ai_prompts.length >= 10}
          onClick={() => update({ ai_prompts: [...selection.ai_prompts, { title: "", prompt: "" }] })}>AI依頼の型を追加</button>
      </section>
    </>}
    {error && <p role="alert" className="text-sm text-status-failed">{error}</p>}
    <button type="button" className="action-primary w-full" onClick={proceed} disabled={busy || (!!preview && !confirmed)}>
      {busy ? "処理中…" : preview ? preview.is_listed ? "全体公開する" : "リンク限定で公開する" : "公開前にプレビュー"}
    </button>
  </div>
}
