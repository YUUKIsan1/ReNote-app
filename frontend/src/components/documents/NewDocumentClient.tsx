"use client"

import Link from "next/link"
import { SheetCreateLink } from "@/components/sheets/SheetCreateLink"
import { useRouter } from "next/navigation"
import { FormEvent, KeyboardEvent, useEffect, useId, useRef, useState } from "react"
import { ArrowLeft, Bot, Check, Hash } from "lucide-react"
import { projectDocumentsPath } from "@/lib/projects/project-view"
import { createDocument } from "@/lib/api/documents"
import { ApiException } from "@/lib/api/client"
import { fetchProjects } from "@/lib/api/projects"
import { DOCUMENT_TYPE_OPTIONS } from "@/components/documents/documentMeta"
import { useIsOffline } from "@/lib/pwa/online-status"
import { OFFLINE_ACTION_REASON } from "@/lib/pwa/outbox-status"
import { DocumentBodyEditor, type DocumentBodyMode } from "@/components/documents/DocumentBodyEditor"
import { SlideUrlField } from "@/components/posts/SlideUrlField"
import { clearUnsavedDraft, DocumentEditToolbar, readUnsavedDraftRecord, useUnsavedChangesGuard } from "@/components/documents/DocumentEditToolbar"
import {
  readDocumentFolderAssignments,
  readSidebarFolders,
  writeDocumentFolderAssignments,
} from "@/lib/documents/sidebarStorage"
import { DOCUMENT_BODY_TEMPLATES, documentHeadingTemplate } from "@/lib/documents/body-templates"
import { DocumentDraftRecovery, type DocumentDraftFields } from "./DocumentDraftRecovery"
import { DocumentOwner } from "./DocumentOwner"
import type { OwnedDraft } from "@/lib/documents/unsaved-draft"
import type { DocumentType } from "@/types/document"
import type { Project } from "@/types/project"

type NewDocumentProps = { initialProjectId?: string; returnToProject?: boolean }
export function NewDocumentClient(props: NewDocumentProps) {
  return <DocumentOwner>{owner => <NewDocumentForm key={owner} {...props} owner={owner} />}</DocumentOwner>
}
function NewDocumentForm({ initialProjectId = "", returnToProject = false, owner }: NewDocumentProps & { owner: string }) {
  const projectContext = returnToProject && Boolean(initialProjectId)
  const router = useRouter()
  const [title, setTitle] = useState("")
  const [documentType, setDocumentType] = useState<DocumentType>("draft")
  const [projectId, setProjectId] = useState(initialProjectId)
  const [projects, setProjects] = useState<Project[]>([])
  const [excerpt, setExcerpt] = useState("")
  const [slideUrl, setSlideUrl] = useState("")
  const [targetFolderId, setTargetFolderId] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [dirty, setDirty] = useState(false)
  const [recoverable, setRecoverable] = useState<OwnedDraft<DocumentDraftFields> | null>(null)
  const saveInFlight = useRef(false)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const isOffline = useIsOffline()
  const [bodyMode, setBodyMode] = useState<DocumentBodyMode>("write")
  const templateHelpId = useId()
  const selectedTemplate = documentHeadingTemplate(excerpt)
  const canSelectTemplate = !excerpt.trim() || Boolean(selectedTemplate)

  const draftKey = projectContext ? `renote:doc-draft:new:project:${initialProjectId}` : "renote:doc-draft:new"
  const { markSaved, draftSaveError } = useUnsavedChangesGuard(dirty, draftKey, {
    title,
    documentType,
    projectId,
    excerpt,
    slideUrl,
    targetFolderId,
  }, owner)

  useEffect(() => {
    let active = true
    void readUnsavedDraftRecord<DocumentDraftFields>(draftKey, owner).then(draft => { if (active) setRecoverable(draft) })
    return () => { active = false }
  }, [draftKey, owner])

  function restoreDraft() {
    if (!recoverable) return
    const draft = recoverable.value
    setTitle(draft.title ?? "")
    setDocumentType(draft.documentType ?? "draft")
    setProjectId(projectContext ? initialProjectId : draft.projectId ?? initialProjectId)
    setExcerpt(draft.excerpt ?? "")
    setSlideUrl(draft.slideUrl ?? "")
    setTargetFolderId(draft.targetFolderId ?? null)
    setRecoverable(null)
    setDirty(true)
  }

  useEffect(() => {
    let active = true

    fetchProjects()
      .then((nextProjects) => {
        if (active) setProjects(nextProjects)
      })
      .catch((fetchError: unknown) => {
        console.error("[documents] failed to fetch projects", fetchError)
      })

    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setTargetFolderId(new URLSearchParams(window.location.search).get("folderId"))
    }, 0)

    return () => window.clearTimeout(timer)
  }, [])

  function handleInputKeyDown(event: KeyboardEvent<HTMLFormElement>) {
    // Keep single-line input confirmation separate from explicitly saving.
    // IME confirmation and keyboard activation of save buttons stay native.
    if (
      event.key === "Enter" &&
      event.target instanceof HTMLInputElement &&
      (event.target.type === "text" || event.target.type === "url") &&
      !event.nativeEvent.isComposing &&
      event.nativeEvent.keyCode !== 229
    ) {
      event.preventDefault()
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saveInFlight.current) return
    const trimmedTitle = title.trim()

    if (!trimmedTitle) {
      setError("タイトルを入力してください")
      return
    }

    saveInFlight.current = true
    setSubmitting(true)
    setError(null)

    try {
      const document = await createDocument({
        title: trimmedTitle,
        document_type: documentType,
        excerpt: excerpt.trim(),
        slide_url: slideUrl.trim() || undefined,
        project_id: projectId || undefined,
      }, owner)
      const targetFolderExists = targetFolderId
        ? readSidebarFolders().some((folder) => folder.id === targetFolderId)
        : false

      if (targetFolderId && targetFolderExists) {
        writeDocumentFolderAssignments({
          ...readDocumentFolderAssignments(),
          [document.id]: targetFolderId,
        })
      }
      const createdProjectId = document.project?.id ?? projectId
      const documentHref = createdProjectId
        ? `/documents/${document.id}?project_id=${encodeURIComponent(createdProjectId)}`
        : `/documents/${document.id}`

      markSaved()
      clearUnsavedDraft(draftKey)
      router.push(projectContext ? projectDocumentsPath(initialProjectId, document.id) : documentHref)
    } catch (createError) {
      saveInFlight.current = false
      const apiError = createError instanceof ApiException ? createError : null
      const status = apiError?.status
      console.error("[documents] failed to create document", {
        http_status: typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 599 ? status : null,
        error_type: apiError ? "api" : createError instanceof TypeError ? "type" : "unknown",
      })
      setError("ドキュメントを作成できませんでした")
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <main className="mx-auto w-full max-w-5xl px-5 py-5 md:px-8">
      {recoverable && <DocumentDraftRecovery savedAt={recoverable.savedAt} onRestore={restoreDraft} onDiscard={() => { clearUnsavedDraft(draftKey); setRecoverable(null) }} />}
      {draftSaveError && <p role="alert" className="my-4 text-sm text-status-failed">端末に書きかけを保存できません。画面を閉じる前に保存してください。</p>}
      <form inert={Boolean(recoverable)} onKeyDown={handleInputKeyDown} onSubmit={handleSubmit}>
        <div className="flex flex-col gap-3 border-b border-border-default pb-4 sm:flex-row sm:items-center sm:justify-between">
          <Link
            className="inline-flex h-11 items-center gap-2 rounded-md px-2 text-sm font-semibold text-text-secondary md:h-10 transition-colors hover:bg-hover hover:text-text-primary"
            href={projectContext ? projectDocumentsPath(initialProjectId) : initialProjectId ? `/documents?project_id=${encodeURIComponent(initialProjectId)}` : "/documents"}
          >
            <ArrowLeft className="h-4 w-4" />
            {projectContext ? "プロジェクトのドキュメント" : "ドキュメント"}
          </Link>
          <div className="flex w-full flex-wrap items-center justify-end gap-2 sm:w-auto">
            <button
              className="hidden h-10 items-center justify-center gap-2 rounded-md border border-border-default px-3 text-sm font-semibold text-text-muted opacity-70 sm:inline-flex"
              disabled
              type="button"
            >
              <Bot className="h-4 w-4" />
              Ren支援
            </button>
            {!submitting && <SheetCreateLink projectId={projectId} returnToProject={projectContext} className="inline-flex min-h-11 items-center justify-center rounded-lg border border-border-default px-3 text-sm font-semibold text-text-secondary hover:bg-hover">スプシを作成</SheetCreateLink>}
            <label className="inline-flex h-11 items-center gap-2 rounded-md border border-border-default bg-card px-3 text-sm text-text-secondary md:h-10">
              <Hash className="h-4 w-4" />
              <select
                className="bg-transparent text-sm font-semibold text-text-primary outline-none"
                onChange={(event) => { setDocumentType(event.target.value as DocumentType); setDirty(true) }}
                value={documentType}
              >
                {DOCUMENT_TYPE_OPTIONS.filter((option) => option.value).map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex h-11 w-full min-w-0 items-center gap-2 rounded-md border border-border-default bg-card px-3 text-sm text-text-secondary md:h-10 sm:w-auto">
              <span className="text-xs font-semibold">プロジェクト</span>
              <select
                aria-label="プロジェクト"
                disabled={projectContext || submitting}
                className="min-w-0 flex-1 bg-transparent text-sm font-semibold text-text-primary outline-none sm:max-w-40"
                onChange={(event) => { setProjectId(event.target.value); setDirty(true) }}
                value={projectId}
              >
                <option value="">未設定</option>
                {projectContext && !projects.some(project => project.id === initialProjectId) && <option value={initialProjectId}>選択したプロジェクト</option>}
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
              </select>
            </label>
            <button
              className="inline-flex h-11 items-center justify-center gap-2 rounded-md bg-brand px-4 text-sm font-semibold text-brand-foreground md:h-10 transition-colors hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-50"
              disabled={submitting || isOffline}
              title={isOffline ? OFFLINE_ACTION_REASON : undefined}
              type="submit"
            >
              <Check className="h-4 w-4" />
              作成する
            </button>
            {isOffline ? (
              <p className="w-full text-xs text-text-muted md:w-auto" role="status">{OFFLINE_ACTION_REASON}</p>
            ) : null}
          </div>
        </div>

        <article className="mx-auto mt-6 max-w-3xl pb-[calc(8.5rem+env(safe-area-inset-bottom))] md:mt-10 md:pb-0">
          <label className="block">
            <span className="sr-only">タイトル</span>
            <input
              className="w-full bg-transparent text-4xl font-semibold leading-tight text-text-primary outline-none placeholder:text-text-muted md:text-5xl"
              onChange={(event) => { setTitle(event.target.value); setDirty(true) }}
              placeholder="無題"
              value={title}
            />
          </label>

          <div className="mt-8">
            <SlideUrlField disabled={submitting} onChange={(v) => { setSlideUrl(v); setDirty(true) }} onError={setError} value={slideUrl} />
          </div>

          <label className="mt-6 grid gap-2 text-sm font-semibold text-text-secondary">
            空の見出しから始める
            <select aria-label="空の見出しから始める" aria-describedby={templateHelpId} className="min-h-11 w-full min-w-0 rounded-lg border border-border-default bg-card px-3 text-base font-normal text-text-primary outline-none focus-visible:ring-2 focus-visible:ring-brand/40 disabled:opacity-50" disabled={!canSelectTemplate || submitting} value={canSelectTemplate ? selectedTemplate?.id ?? "" : "editing"} onChange={event => {
              if (!canSelectTemplate || submitting) return
              const template = DOCUMENT_BODY_TEMPLATES.find(item => item.id === event.target.value)
              if (event.target.value && !template) return
              setExcerpt(template?.body ?? ""); setDirty(true)
            }}>
              <option value="">見出しなし</option>
              {!canSelectTemplate && <option value="editing" disabled>本文を編集中</option>}
              {DOCUMENT_BODY_TEMPLATES.map(template => <option key={template.id} value={template.id}>{template.name}</option>)}
            </select>
          </label>
          <p id={templateHelpId} className="mt-2 text-xs leading-5 text-text-muted">見出しだけの間は選び直せます。本文を書き始めると変更できません。入力を見出しだけに戻すと、再び選べます。</p>

          <DocumentBodyEditor
            mode={bodyMode}
            onModeChange={setBodyMode}
            onChange={(v) => { setExcerpt(v); setDirty(true) }}
            placeholder="Markdownで書き始める..."
            textareaRef={textareaRef}
            value={excerpt}
          />
        </article>

        <p className="mx-auto mt-4 max-w-3xl text-xs leading-5 text-text-muted">公開する場合はプロジェクトを選び、作成後のプレビューから「承認して公開」します。</p>

        {error && (
          <div className="mx-auto mt-4 max-w-3xl rounded-lg border border-status-failed/30 bg-status-failed/10 p-4 text-sm text-status-failed">
            {error}
          </div>
        )}

        <DocumentEditToolbar
          saveDisabled={isOffline}
          formattingDisabled={bodyMode === "preview"}
          onChange={(v) => { setExcerpt(v); setDirty(true) }}
          submitting={submitting}
          textareaRef={textareaRef}
          value={excerpt}
        />
      </form>
    </main>
  )
}
