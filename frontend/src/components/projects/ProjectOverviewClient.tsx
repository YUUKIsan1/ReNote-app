"use client"

import Link from "next/link"
import { useRef, useState } from "react"
import { Pencil, FileText, ChevronRight } from "lucide-react"
import { nextProjectTask } from "@/lib/projects/mobile-detail"
import { projectDocumentsPath, projectViewPath } from "@/lib/projects/project-view"
import { ProjectShell, OutcomeLine } from "@/components/projects/ProjectShell"
import { ProjectDetailProvider, ProjectCollectionNotice, useProjectDetail, PROJECT_CONTROL } from "./ProjectDetailProvider"
import { ProjectTaskRow } from "./ProjectTaskRows"

export function ProjectOverviewClient({ projectId }: { projectId: string }) {
  return <ProjectDetailProvider projectId={projectId} requireCollections><ProjectOverviewContent /></ProjectDetailProvider>
}
function ProjectOverviewContent() {
  const { project, projectId, tasks, documents, saveProject } = useProjectDetail()
  const nextTask = !tasks.loading && !tasks.error ? nextProjectTask(tasks.items) : null
  const latest = [...documents.items].sort((a, b) => Date.parse(b.generated_at) - Date.parse(a.generated_at)).slice(0, 2)
  return <ProjectShell activeView="inbox" projectId={projectId} projectName={project?.name ?? ""} outcome={project?.outcome ?? ""} metadataLoading={!project} canManageInvite={project?.can_manage_invite} statusOptions={project?.status_options}>
    {project ? <div className="space-y-4">
      <section className="rounded-lg border border-border-default bg-card">
        <DescriptionCard description={project.description ?? ""} onSave={(description) => saveProject({ description })} />
        <div className="border-t border-border-default p-4"><p className="text-xs text-text-muted">成果の一文</p><OutcomeLine initialValue={project.outcome ?? ""} onSave={(outcome) => saveProject({ outcome })} projectId={projectId} /></div>
      </section>
      <section className="space-y-3"><div className="flex items-center justify-between gap-2"><h2 className="text-base font-semibold text-text-primary">直近の対応タスク</h2><Link className={PROJECT_CONTROL} href={projectViewPath(projectId)}>すべて見る<ChevronRight aria-hidden className="h-4 w-4" /></Link></div><ProjectCollectionNotice collection={tasks} kind="tasks" />{nextTask ? <ProjectTaskRow task={nextTask} /> : !tasks.loading && !tasks.error ? <p className="rounded-lg border border-border-default bg-card p-4 text-sm text-text-secondary">未完了のタスクはありません。</p> : null}</section>
      <section className="space-y-3"><div className="flex items-center justify-between gap-2"><h2 className="text-base font-semibold text-text-primary">関連ドキュメント</h2><Link className={PROJECT_CONTROL} href={projectDocumentsPath(projectId)}>一覧<ChevronRight aria-hidden className="h-4 w-4" /></Link></div><ProjectCollectionNotice collection={documents} kind="documents" />{latest.map((document) => <Link key={document.id} className="flex min-h-11 items-center gap-3 rounded-lg border border-border-default bg-card p-4 text-sm text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand" href={projectDocumentsPath(projectId, document.id)}><FileText aria-hidden className="h-5 w-5 shrink-0 text-brand" /><span className="min-w-0 flex-1 break-words">{document.title || "無題のドキュメント"}</span><ChevronRight aria-hidden className="h-4 w-4 shrink-0 text-text-muted" /></Link>)}{!documents.loading && !documents.error && latest.length === 0 && <p className="rounded-lg border border-border-default bg-card p-4 text-sm text-text-secondary">関連するドキュメントはまだありません。</p>}</section>
    </div> : <p role="status" className="text-sm text-text-muted">概要を読み込み中…</p>}
  </ProjectShell>
}

function DescriptionCard({
  description,
  onSave,
}: {
  description: string
  onSave: (description: string) => Promise<void>
}) {
  return <DescriptionEditor key={description} initialValue={description} onSave={onSave} />
}

function DescriptionEditor({
  initialValue,
  onSave,
}: {
  initialValue: string
  onSave: (description: string) => Promise<void>
}) {
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState(initialValue)
  const [composing, setComposing] = useState(false)
  const savedRef = useRef(initialValue)
  const [error, setError] = useState(false)

  async function persist() {
    const next = value.trim()
    if (next !== savedRef.current.trim()) {
      try { await onSave(next); setError(false) } catch { setError(true); return }
      savedRef.current = next
      setValue(next)
    }
    setEditing(false)
  }

  return (
    <header className="px-4 py-4">
      <div className="flex items-start justify-between gap-3">
        <h2 className="text-sm font-semibold text-text-primary">目的</h2>
        {editing ? null : (
          <button
            aria-label="プロジェクトの説明を編集"
            className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-text-muted md:h-8 md:w-8 transition-colors hover:bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
            onClick={() => setEditing(true)}
            type="button"
          >
            <Pencil aria-hidden className="h-4 w-4" />
          </button>
        )}
      </div>
      {error && <p role="alert" className="mt-2 text-sm text-status-failed">保存できませんでした。入力内容を残しています。</p>}
      {editing ? (
        <label className="mt-2 block">
          <span className="sr-only">プロジェクトの説明</span>
          <textarea
            autoFocus
            className="min-h-20 w-full resize-y rounded-md border border-border-default bg-primary px-3 py-2 text-base leading-6 text-text-primary outline-none placeholder:text-text-muted focus-visible:ring-2 focus-visible:ring-brand/40"
            onBlur={() => {
              if (!composing) void persist()
            }}
            onChange={(event) => setValue(event.target.value)}
            onCompositionEnd={(event) => {
              setComposing(false)
              setValue(event.currentTarget.value)
            }}
            onCompositionStart={() => setComposing(true)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                setValue(savedRef.current)
                setEditing(false)
              }
            }}
            placeholder="このプロジェクトの説明を追加しましょう。"
            value={value}
          />
        </label>
      ) : (
        <p className={`mt-2 text-sm leading-6 ${value ? "text-text-secondary" : "text-text-muted"}`}>
          {value || "このプロジェクトの説明を追加しましょう。"}
        </p>
      )}
    </header>
  )
}
