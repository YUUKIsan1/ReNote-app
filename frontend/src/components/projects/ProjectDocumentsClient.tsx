"use client"

import { ProtectionBadge } from "@/components/security/ProtectionBadge"

import { LoadingRows } from "@/components/common/LoadingRows"
import { RetryLabel } from "@/components/common/ActionFeedback"
import Link from "next/link"
import { DocumentSheetClient } from "@/components/sheets/DocumentSheetClient"
import { useSearchParams } from "next/navigation"
import { useEffect, useRef, useState } from "react"
import { FileText, Paperclip, ExternalLink } from "lucide-react"
import { MarkdownContent } from "@/components/markdown/MarkdownContent"
import { ProjectShell } from "@/components/projects/ProjectShell"
import { ProjectDetailProvider, ProjectCollectionNotice, useProjectDetail, PROJECT_CONTROL } from "./ProjectDetailProvider"
import { useDocumentWikiLinks } from "@/hooks/useDocumentWikiLinks"
import { fetchDocument } from "@/lib/api/documents"
import { useDocumentListRevision } from "@/lib/documents/events"
import { PUBLISHED_MARKDOWN_DENSITY } from "@/lib/markdown/markdown-components"
import { projectDocumentsPath } from "@/lib/projects/project-view"
import { projectReferenceLinks, safeProjectReference } from "@/lib/projects/mobile-detail"
import type { DocumentDetail } from "@/types/document"

export function ProjectDocumentsClient({ projectId }: { projectId: string }) {
  return <ProjectDetailProvider projectId={projectId} requireCollections><ProjectDocumentsContent /></ProjectDetailProvider>
}
function ProjectDocumentsContent() {
  const { project, projectId } = useProjectDetail()
  return <ProjectShell projectId={projectId} projectName={project?.name ?? ""} outcome={project?.outcome ?? ""} canManageInvite={project?.can_manage_invite} statusOptions={project?.status_options} metadataLoading={!project}>
    {project ? <DocumentLibrary /> : <LoadingRows label="プロジェクトを読み込み中…" />}
  </ProjectShell>
}

const DOCUMENT_LABEL = { research: "調査", draft: "下書き", code: "コード", review: "レビュー" } as const
function DocumentLibrary() {
  const { documents, tasks, owner, projectId, retry } = useProjectDetail()
  const rawId = useSearchParams().get("document")
  const documentId = rawId && /^[1-9][0-9]*$/.test(rawId) ? rawId : null
  const [visibleCount, setVisibleCount] = useState(20)
  const selected = rawId !== null
  const links = projectReferenceLinks(tasks.items)
  return <div className="grid min-w-0 gap-6 md:grid-cols-[280px_minmax(0,1fr)]">
    <section aria-label="プロジェクトのドキュメント一覧" className={`${selected ? "hidden md:block" : ""} min-w-0 space-y-3`}>
      <h2 className="text-base font-semibold text-text-primary">ドキュメント</h2>
      <ProjectCollectionNotice collection={documents} kind="documents" />
      <ul className="space-y-3">{documents.items.slice(0, visibleCount).map((item) => {
        const slide = safeProjectReference(item.slide_url)
        return <li key={item.id} className={`min-w-0 overflow-hidden rounded-lg border bg-card ${documentId === item.id ? "border-brand" : "border-border-default"}`}>
          <Link aria-current={documentId === item.id ? "page" : undefined} className="block min-h-11 p-4 [overflow-wrap:anywhere] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand" href={projectDocumentsPath(projectId, item.id)}>
            <div className="flex items-start gap-2"><FileText aria-hidden className="h-5 w-5 shrink-0 text-brand" /><h3 className="text-sm font-semibold text-text-primary">{item.title || "無題のドキュメント"}</h3></div>
            <p className="mt-2 text-xs text-text-muted">{item.content_format === "sheet" ? "スプシ" : DOCUMENT_LABEL[item.document_type] ?? "ドキュメント"}</p>
            {item.protection_enabled ? <ProtectionBadge /> : item.excerpt && <p className="mt-2 line-clamp-3 whitespace-pre-wrap text-sm leading-6 text-text-secondary">{item.excerpt}</p>}
          </Link>
          {slide && <a className="flex min-h-11 items-center gap-2 border-t border-border-default px-4 text-xs text-text-secondary" href={slide} rel="noopener noreferrer" target="_blank"><Paperclip aria-hidden className="h-4 w-4" />添付を開く<ExternalLink aria-hidden className="h-3.5 w-3.5" /></a>}
        </li>
      })}</ul>
      {!documents.loading && !documents.error && documents.items.length === 0 && <p className="rounded-lg border border-border-default bg-card p-4 text-sm text-text-secondary">このプロジェクトには表示できるドキュメントがありません。「新規作成」から資料を作成できます。</p>}
      {!documents.error && !documents.loading && (documents.items.length > visibleCount || documents.more) &&
        <button className={`${PROJECT_CONTROL} w-full`} onClick={() => {
          if (documents.items.length <= visibleCount) documents.more?.()
          setVisibleCount(n => n + 20)
        }}>さらに読み込む</button>}
      {tasks.error && <div role="alert" className="space-y-3 text-sm text-text-secondary">
        <p>参照リンクを取得できませんでした。</p>
        <button type="button" className={PROJECT_CONTROL} onClick={tasks.more ?? retry}>参照リンクを再取得する</button>
      </div>}
      {links.length > 0 && <section className="space-y-2 pt-4"><h2 className="text-base font-semibold text-text-primary">参照リンク</h2>{links.map((link) => <a key={link.href} className="flex min-h-11 items-center gap-2 rounded-lg border border-border-default bg-card p-4 text-sm text-text-primary [overflow-wrap:anywhere]" href={link.href} target="_blank" rel="noopener noreferrer"><ExternalLink aria-hidden className="h-4 w-4 shrink-0 text-brand" /><span>{link.title}</span></a>)}</section>}
      {tasks.loading ? <LoadingRows label="参照リンクを読み込み中…" rows={1} /> : !tasks.error && tasks.more &&
        <button type="button" className={`${PROJECT_CONTROL} w-full`} onClick={tasks.more}>参照リンクをさらに表示する</button>}
    </section>
    <section aria-label="ドキュメント本文" className={`${!selected ? "hidden md:block" : ""} min-w-0`}>
      {selected ? <>
        <Link className={`${PROJECT_CONTROL} mb-5 md:hidden`} href={projectDocumentsPath(projectId)}>← 一覧に戻る</Link>
        {documentId ? <DocumentReader key={documentId} documentId={documentId} owner={owner} projectId={projectId} /> : <p role="alert" className="text-sm text-text-secondary">このドキュメントを開けません。一覧から選び直してください。</p>}
      </> : <p className="rounded-lg border border-border-default bg-card p-4 text-sm text-text-secondary">一覧から資料を選ぶと、ここに全文が表示されます。</p>}
    </section>
  </div>
}

function DocumentReader({ documentId, owner, projectId }: { documentId: string; owner: string; projectId: string }) {
  const [document, setDocument] = useState<DocumentDetail | null>(null)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const revision = useDocumentListRevision()
  useEffect(() => {
    let active = true
    void fetchDocument(documentId, owner).then((value) => {
      if (value.id !== documentId || value.project?.id !== projectId) throw new Error("Document mismatch")
      if (active) { setDocument(value.protection_enabled ? { ...value, body: "", excerpt: "" } : value); setFailed(false) }
    }).catch(() => { if (active) setFailed(true) })
    return () => { active = false }
  }, [documentId, owner, projectId, attempt, revision])
  if (failed) return <div role="alert" className="space-y-3"><p className="text-text-secondary">ドキュメントを読み込めません。削除済みか、アクセス権がない可能性があります。</p><button className={PROJECT_CONTROL} onClick={() => { setDocument(null); setFailed(false); setAttempt((n) => n + 1) }}><RetryLabel /></button></div>
  if (!document) return <LoadingRows label="本文を読み込み中…" />
  if (document.protection_enabled) return <div className="grid gap-3">
    <ProtectionBadge />
    <h2 className="break-words font-semibold">{document.title}</h2>
    <Link className="action-secondary justify-self-start" href={`/documents/${documentId}?project_id=${projectId}`}>保護中のドキュメントを開く</Link>
  </div>
  return document.content_format === "sheet" ? <DocumentSheetClient documentId={documentId} projectId={projectId} owner={owner} embedded /> : <DocumentBody document={document} projectId={projectId} />
}

function DocumentBody({ document, projectId }: { document: DocumentDetail; projectId: string }) {
  const heading = useRef<HTMLHeadingElement>(null)
  const wikiLinks = useDocumentWikiLinks(document.document_kind !== "post", document.external_source === "obsidian" ? document.external_id : null)
  useEffect(() => { heading.current?.focus({ preventScroll: true }) }, [])
  return <article className="min-w-0">
    <h2 ref={heading} tabIndex={-1} className="[overflow-wrap:anywhere] text-2xl font-semibold text-text-primary outline-none">{document.title || "無題のドキュメント"}</h2>
    <div className="mt-3 flex flex-wrap gap-2"><Link className={PROJECT_CONTROL} href={`/documents/${document.id}?${new URLSearchParams({ project_id: projectId }).toString()}`}>詳細・編集を開く</Link></div>
    {document.body.trim() ? <MarkdownContent className="mt-6" density={PUBLISHED_MARKDOWN_DENSITY} markdown={document.body} obsidian={wikiLinks} /> : <p className="mt-6 text-text-secondary">本文はまだありません。</p>}
  </article>
}
