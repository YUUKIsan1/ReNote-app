"use client"

import { useReducer } from "react"
import { ContentProtection, useProtectionExpiry } from "@/components/security/ContentProtection"

import { ActionLabel } from "@/components/common/ActionFeedback"
import Link from "next/link"
import { DocumentSheetClient } from "@/components/sheets/DocumentSheetClient"
import { useRouter } from "next/navigation"
import { FormEvent, useCallback, useEffect, useRef, useState } from "react"
import { ArrowLeft, Bot, Check, Hash } from "lucide-react"
import { fetchDocument, updateDocument } from "@/lib/api/documents"
import { ApiException } from "@/lib/api/client"
import { DocumentDraftRecovery, type DocumentDraftFields } from "./DocumentDraftRecovery"
import { DocumentOwner } from "./DocumentOwner"
import { DocumentUnavailable, matchesDocumentContext } from "./DocumentContext"
import type { OwnedDraft } from "@/lib/documents/unsaved-draft"
import { fetchProjects } from "@/lib/api/projects"
import { DOCUMENT_TYPE_OPTIONS } from "@/components/documents/documentMeta"
import { QueuedOfflineError } from "@/lib/pwa/outbox"
import { useIsOffline } from "@/lib/pwa/online-status"
import { OFFLINE_ACTION_REASON } from "@/lib/pwa/outbox-status"
import { DocumentBodyEditor, type DocumentBodyMode } from "@/components/documents/DocumentBodyEditor"
import { SlideUrlField } from "@/components/posts/SlideUrlField"
import { clearUnsavedDraft, DocumentEditToolbar, readUnsavedDraftRecord, useUnsavedChangesGuard } from "@/components/documents/DocumentEditToolbar"
import type { DocumentType, DocumentDetail } from "@/types/document"
import type { Project } from "@/types/project"
import { PageLoading } from "@/components/common/PageLoading"
import { useConfirmDialog } from "@/components/common/ConfirmDialogProvider"
import { useTaskDetailCloseGuard } from "@/components/tasks/TaskDetailDialog"
import { usePopupEditGuard } from "@/lib/navigation/use-popup-edit-guard"

type EditDocumentProps = {
  documentId: string
  projectContextId?: string
  /** Set inside DocumentPopup: saving and cancelling return to the detail instead of navigating. */
  popup?: { onCancel: () => void; onClose: () => void; onSaved: (document: DocumentDetail) => void }
}
export function EditDocumentClient({ owner: knownOwner, ...props }: EditDocumentProps & { owner?: string }) {
  const [revision, refresh] = useReducer(n => n + 1, 0)
  const key = `${props.documentId}:${props.projectContextId ?? ""}:${revision}`
  if (knownOwner) return <EditDocumentForm key={`${knownOwner}:${key}`} refresh={refresh} {...props} owner={knownOwner} />
  return <DocumentOwner>{owner => <EditDocumentForm key={`${owner}:${key}`} refresh={refresh} {...props} owner={owner} />}</DocumentOwner>
}
function EditDocumentForm({ documentId, projectContextId, owner, popup, refresh }: EditDocumentProps & { owner: string; refresh: () => void }) {
  const [protection, setProtection] = useState<Pick<DocumentDetail, "protection_enabled" | "locked" | "unlocked_until" | "title">>()
  useProtectionExpiry(protection?.unlocked_until, refresh)
  const router = useRouter()
  const [isSheet, setIsSheet] = useState(false)
  const [title, setTitle] = useState("")
  const [documentType, setDocumentType] = useState<DocumentType>("draft")
  const [projectId, setProjectId] = useState("")
  const [projects, setProjects] = useState<Project[]>([])
  const [excerpt, setExcerpt] = useState("")
  const [sourcePath, setSourcePath] = useState<string | null>(null)
  const [slideUrl, setSlideUrl] = useState("")
  const [shipOn, setShipOn] = useState("")
  const [loading, setLoading] = useState(true)
  const [unavailable, setUnavailable] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [dirty, setDirty] = useState(false)
  const [recoverable, setRecoverable] = useState<OwnedDraft<DocumentDraftFields> | null>(null)
  const [baseUpdatedAt, setBaseUpdatedAt] = useState<string | null>(null)
  const [serverUpdatedAt, setServerUpdatedAt] = useState<string | null>(null)
  const [conflict, setConflict] = useState(false)
  const [latestForReview, setLatestForReview] = useState<DocumentDetail | null>(null)
  const [readingLatest, setReadingLatest] = useState(false)
  const [reviewError, setReviewError] = useState<string | null>(null)
  const readInFlight = useRef(false)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const saveInFlight = useRef(false)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const isOffline = useIsOffline()
  const [queued, setQueued] = useState(false)
  const [bodyMode, setBodyMode] = useState<DocumentBodyMode>("write")

  const draftKey = `renote:doc-draft:${documentId}`
  const { markSaved, draftSaveError } = useUnsavedChangesGuard(dirty, protection?.protection_enabled ? undefined : draftKey, {
    title,
    documentType,
    projectId,
    excerpt,
    slideUrl,
    shipOn,
    baseUpdatedAt,
  }, owner, !popup)
  usePopupEditGuard(Boolean(popup) && dirty)
  const confirm = useConfirmDialog()
  const confirmLeave = useCallback(() => {
    if (saveInFlight.current) return false
    if (!dirty) return true
    return confirm({
      title: "編集を終了しますか？",
      description: protection?.protection_enabled || draftSaveError
        ? "保存していない変更は失われます。端末にも書きかけを残せていません。"
        : "変更はまだ保存されていません。書きかけはこの端末に残り、次に編集を開いたときに復元できます。",
      confirmLabel: "保存せずに終了",
    })
  }, [confirm, dirty, draftSaveError, protection?.protection_enabled])
  useTaskDetailCloseGuard(confirmLeave, submitting)
  const popupHeading = useRef<HTMLHeadingElement>(null)
  useEffect(() => { if (!loading) popupHeading.current?.focus() }, [loading])

  useEffect(() => {
    let active = true

    fetchDocument(documentId, owner)
      .then(async document => {
        if (!active) return
        if (!matchesDocumentContext(document, documentId, projectContextId)) {
          setUnavailable(true)
          return
        }
        if (document.protection_enabled) {
          clearUnsavedDraft(draftKey)
          setProtection({ protection_enabled: true, locked: document.locked, unlocked_until: document.unlocked_until, title: document.title })
          if (document.locked) return
        }
        const draft = document.protection_enabled ? null : await readUnsavedDraftRecord<DocumentDraftFields>(draftKey, owner)
        if (!active) return
        setIsSheet(document.content_format === "sheet")
        if (document.content_format === "sheet") { setError(null); return }
        setQueued(Boolean(document.offline_pending))
        setTitle(document.title)
        setDocumentType(document.document_type)
        setProjectId(document.project?.id ?? "")
        setExcerpt(document.body)
        setSourcePath(document.external_source === "obsidian" ? document.external_id : null)
        setSlideUrl(document.slide_url ?? "")
        setShipOn(document.ship_on ?? "")
        setRecoverable(draft)
        setBaseUpdatedAt(document.updated_at ?? null)
        setServerUpdatedAt(document.updated_at ?? null)
        setError(null)
      })
      .catch(() => {
        if (!active) return
        if (projectContextId !== undefined) {
          setUnavailable(true)
          return
        }
        setError("ドキュメントを取得できませんでした")
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => {
      active = false
    }
  }, [documentId, draftKey, owner, projectContextId])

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

  function restoreDraft() {
    if (!recoverable) return
    const draft = recoverable.value
    setTitle(draft.title ?? title)
    setDocumentType(draft.documentType ?? documentType)
    setProjectId(draft.projectId ?? projectId)
    setExcerpt(draft.excerpt ?? excerpt)
    setSlideUrl(draft.slideUrl ?? slideUrl)
    setShipOn(draft.shipOn ?? shipOn)
    setBaseUpdatedAt(draft.baseUpdatedAt ?? serverUpdatedAt)
    if (draft.baseUpdatedAt && serverUpdatedAt && draft.baseUpdatedAt !== serverUpdatedAt) {
      setConflict(true)
      setError("保存済みのドキュメントは更新されています。復元した入力と書きかけは保持しています。最新をこの画面で確認して編集を続けてください。")
    }
    setRecoverable(null)
    setDirty(true)
  }

  async function readLatest() {
    if (readInFlight.current || isOffline) return
    readInFlight.current = true
    setReadingLatest(true)
    setReviewError(null)
    setLatestForReview(null)
    try {
      const latest = await fetchDocument(documentId, owner)
      if (!alive.current) return
      if (!matchesDocumentContext(latest, documentId, projectContextId)) throw new Error("invalid_document_context")
      if (latest.locked || Boolean(latest.protection_enabled) !== Boolean(protection?.protection_enabled)) { refresh(); return }
      if (latest.content_format === "sheet" || typeof latest.updated_at !== "string" || !latest.updated_at) throw new Error("invalid_document_version")
      setLatestForReview(latest)
    } catch {
      if (alive.current) setReviewError("最新の内容を取得できませんでした。入力を残したまま再試行できます。")
    } finally {
      readInFlight.current = false
      if (alive.current) setReadingLatest(false)
    }
  }

  function acknowledgeLatest() {
    if (!latestForReview?.updated_at || readingLatest) return
    // Advance only after explicit review; never replace the user's input.
    // A subsequent change on the server must still fail the ordinary CAS.
    setBaseUpdatedAt(latestForReview.updated_at)
    setServerUpdatedAt(latestForReview.updated_at)
    setConflict(false)
    setError(null)
    setLatestForReview(null)
    setDirty(true)
  }

  const canQueue = !!baseUpdatedAt && !protection?.protection_enabled && !isSheet
  const offlineBlocked = isOffline && !canQueue

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saveInFlight.current || conflict || offlineBlocked) return
    const trimmedTitle = title.trim()

    if (!trimmedTitle) {
      setError("タイトルを入力してください")
      return
    }

    saveInFlight.current = true
    setSubmitting(true)
    setError(null)

    try {
      const document = await updateDocument(documentId, {
        title: trimmedTitle,
        document_type: documentType,
        excerpt: excerpt.trim(),
        slide_url: slideUrl.trim(),
        project_id: projectId,
        ship_on: shipOn.trim() ? shipOn.trim() : null,
        ...(baseUpdatedAt ? { expected_updated_at: baseUpdatedAt } : {}),
      }, owner, canQueue)
      markSaved()
      clearUnsavedDraft(draftKey)
      if (popup) {
        popup.onSaved(document)
        return
      }
      const contextQuery = projectContextId && document.project?.id === projectContextId ? `?project_id=${encodeURIComponent(projectContextId)}` : ""
      router.push(`/documents/${document.id}${contextQuery}`)
    } catch (updateError) {
      if (updateError instanceof QueuedOfflineError) {
        markSaved()
        clearUnsavedDraft(draftKey)
        setQueued(true)
        return
      }
      const stale = updateError instanceof ApiException && updateError.status === 409 && updateError.error?.code === "document_conflict"
      setConflict(stale)
      setLatestForReview(null)
      setReviewError(null)
      setError(stale ? "別の端末で更新されています。入力と書きかけは保持しています。最新をこの画面で確認して編集を続けてください。" : "ドキュメントを更新できませんでした")
    } finally {
      saveInFlight.current = false
      setSubmitting(false)
    }
  }

  if (loading) {
    return <PageLoading label="ドキュメントを読み込み中…" />
  }

  if (unavailable) return <DocumentUnavailable projectId={projectContextId} onClose={popup?.onClose} />
  if (protection?.locked) return <ContentProtection kind="document" id={documentId} owner={owner} enabled lockedTitle={protection.title} refresh={refresh} />
  if (isSheet) return <DocumentSheetClient documentId={documentId} projectId={projectContextId} />

  const Root = popup ? "div" : "main"
  return (
    <Root className={popup ? undefined : "mx-auto w-full max-w-5xl px-5 py-5 md:px-8"}>
      {popup && <h2 className="sr-only" ref={popupHeading} tabIndex={-1}>ドキュメントを編集</h2>}
      {protection?.protection_enabled && <p className="my-3 text-sm text-brand">保護中の本文は端末に下書きを残しません。オフラインでは保存できません。認証期限が切れる前に保存してください。</p>}
      {queued && !dirty && <p role="status" className="my-3 text-sm text-status-pending">この端末に保存しました。送信待ちです。</p>}
      {recoverable && <DocumentDraftRecovery savedAt={recoverable.savedAt} newer={Boolean(serverUpdatedAt && recoverable.value.baseUpdatedAt !== serverUpdatedAt)} onRestore={restoreDraft} onDiscard={() => { clearUnsavedDraft(draftKey); setRecoverable(null) }} />}
      {draftSaveError && <p role="alert" className="my-4 text-sm text-status-failed">端末に書きかけを保存できません。画面を閉じる前に保存してください。</p>}
      {conflict && <p role="alert" className="my-4 rounded-lg border border-status-failed/30 bg-status-failed/10 p-4 text-sm text-status-failed">{error}</p>}
      {conflict && <section aria-label="保存競合の確認" className="my-4 space-y-4 rounded-lg border border-border-default bg-card p-4 text-sm">
        <p className="leading-6 text-text-secondary">最新と手元の内容を見比べて、下の編集欄を修正してください。確認後も、保存ボタンを押すまではサーバーの内容を変更しません。</p>
        <button aria-busy={readingLatest} type="button" className="action-secondary" disabled={readingLatest || isOffline} onClick={() => void readLatest()}><ActionLabel busy={readingLatest} pendingText="確認中…">最新をこの画面で確認</ActionLabel></button>
        {reviewError && <p role="alert" className="text-status-failed">{reviewError}</p>}
        {latestForReview && <div className="space-y-3">
          <h2 className="font-semibold text-text-primary">保存済みの最新の内容</h2>
          <p className="break-words text-text-primary">{latestForReview.title}</p>
          <dl className="space-y-1 break-words text-text-secondary">
            <div><dt className="inline font-semibold">種別：</dt><dd className="inline">{DOCUMENT_TYPE_OPTIONS.find(option => option.value === latestForReview.document_type)?.label}</dd></div>
            <div><dt className="inline font-semibold">プロジェクト：</dt><dd className="inline">{latestForReview.project?.name ?? "未設定"}</dd></div>
            <div><dt className="inline font-semibold">スライドURL：</dt><dd className="inline">{latestForReview.slide_url || "未設定"}</dd></div>
            <div><dt className="inline font-semibold">今日出す：</dt><dd className="inline">{latestForReview.ship_on || "未設定"}</dd></div>
          </dl>
          <label className="block text-text-secondary">最新の本文<textarea aria-label="最新の本文" readOnly className="mt-2 min-h-32 max-h-64 w-full rounded-md border border-border-default bg-card p-3 text-base text-text-primary" value={latestForReview.body ?? ""} /></label>
          <p className="leading-6 text-text-secondary">次の操作は手元のタイトル・本文・属性を残したまま、保存の基準をこの版に更新します。その後の「保存」で編集欄の内容に置き換えます。もう一度更新があれば再び競合を確認します。</p>
          <button type="button" className="action-primary" disabled={readingLatest} onClick={acknowledgeLatest}>この版を確認して編集を続ける</button>
        </div>}
      </section>}
      <form inert={Boolean(recoverable)} onSubmit={handleSubmit}>
        <div className="flex flex-col gap-3 border-b border-border-default pb-4 sm:flex-row sm:items-center sm:justify-between">
          {popup ? <button
            className="inline-flex h-11 items-center gap-2 self-start rounded-md px-2 text-sm font-semibold text-text-secondary md:h-10 transition-colors hover:bg-hover hover:text-text-primary disabled:opacity-50"
            disabled={submitting}
            onClick={async () => { if (await confirmLeave()) popup.onCancel() }}
            type="button"
          >
            <ArrowLeft className="h-4 w-4" />
            詳細に戻る
          </button> : <Link
            className="inline-flex h-11 items-center gap-2 rounded-md px-2 text-sm font-semibold text-text-secondary md:h-10 transition-colors hover:bg-hover hover:text-text-primary"
            data-task-popup="false"
            href={projectContextId ? `/documents/${documentId}?project_id=${encodeURIComponent(projectContextId)}` : `/documents/${documentId}`}
          >
            <ArrowLeft className="h-4 w-4" />
            {projectContextId ? "プロジェクトのドキュメント" : "ドキュメント"}
          </Link>}
          <div className="flex w-full flex-wrap items-center justify-end gap-2 sm:w-auto">
            <button
              className="action-secondary hidden sm:inline-flex"
              disabled
              type="button"
            >
              <Bot className="h-4 w-4" />
              Ren支援
            </button>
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
                className="min-w-0 flex-1 bg-transparent text-sm font-semibold text-text-primary outline-none sm:max-w-40"
                onChange={(event) => { setProjectId(event.target.value); setDirty(true) }}
                value={projectId}
              >
                <option value="">未設定</option>
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
              </select>
            </label>
            <button
              aria-busy={submitting}
              className="action-primary"
              disabled={submitting || offlineBlocked || conflict}
              title={offlineBlocked ? OFFLINE_ACTION_REASON : undefined}
              type="submit"
            >
              <ActionLabel busy={submitting} pendingText="保存中…" icon={<Check className="h-4 w-4" />}>保存</ActionLabel>
            </button>
            {offlineBlocked ? (
              <p className="w-full text-xs text-text-muted md:w-auto" role="status">{protection?.protection_enabled ? "保護中のドキュメントはオフラインでは保存できません" : OFFLINE_ACTION_REASON}</p>
            ) : null}
          </div>
        </div>

        <article className={`mx-auto mt-6 max-w-3xl md:pb-0 ${popup ? "pb-6 md:mt-8" : "pb-[calc(8.5rem+env(safe-area-inset-bottom))] md:mt-10"}`}>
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

          <label className="mt-6 flex max-w-xs flex-col gap-2">
            <span className="text-sm font-semibold text-text-secondary">今日出す</span>
            <input
              className="h-11 rounded-md border border-border-default bg-card px-3 text-sm text-text-primary outline-none focus:border-brand focus:ring-2 focus:ring-brand/40 md:h-10"
              disabled={submitting}
              onChange={(event) => { setShipOn(event.target.value); setDirty(true) }}
              type="date"
              value={shipOn}
            />
            <span className="text-xs text-text-muted">ホームの今日欄に並べる日付。空欄で解除。</span>
          </label>

          <DocumentBodyEditor
            mode={bodyMode}
            onModeChange={setBodyMode}
            onChange={(v) => { setExcerpt(v); setDirty(true) }}
            placeholder="書き始める..."
            sourcePath={sourcePath}
            textareaRef={textareaRef}
            value={excerpt}
          />
        </article>

        {error && !conflict && (
          <div className="mx-auto mt-4 max-w-3xl rounded-lg border border-status-failed/30 bg-status-failed/10 p-4 text-sm text-status-failed">
            {error}
          </div>
        )}

        <DocumentEditToolbar
          inDialog={Boolean(popup)}
          saveDisabled={offlineBlocked || conflict}
          formattingDisabled={bodyMode === "preview"}
          onChange={(v) => { setExcerpt(v); setDirty(true) }}
          submitting={submitting}
          textareaRef={textareaRef}
          value={excerpt}
        />
      </form>
    </Root>
  )
}
