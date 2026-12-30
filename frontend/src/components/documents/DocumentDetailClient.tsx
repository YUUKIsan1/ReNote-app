"use client"

import { AppSummary } from "@/components/assistant/AppAI"
import { useEffect, useLayoutEffect, useReducer, useRef, useState } from "react"
import { isPostsEnabled } from "@/lib/launch-flags"
import { ContentProtection, useProtectionExpiry } from "@/components/security/ContentProtection"

import { ActionLabel } from "@/components/common/ActionFeedback"
import Link from "next/link"
import { useRouter } from "next/navigation"
import type { ReactNode } from "react"
import { DocumentSheetClient } from "@/components/sheets/DocumentSheetClient"
import { SheetOwner as PrivateOwner } from "@/components/sheets/SheetOwner"
import { BotRequestPanel } from "@/components/bot/BotRequestPanel"
import { ReviewMarkdown } from "@/components/documents/review/ReviewMarkdown"
import { DocumentReviewControls } from "@/components/documents/review/DocumentReviewControls"
import { canShareForReview } from "@/lib/documents/review-blocks"
import { useDocumentWikiLinks } from "@/hooks/useDocumentWikiLinks"
import { useIsOffline } from "@/lib/pwa/online-status"
import { OFFLINE_ACTION_REASON } from "@/lib/pwa/outbox-status"
import { ReadingToc, useReadingChrome } from "@/components/reading/ReadingMode"
import { PUBLISHED_MARKDOWN_DENSITY } from "@/lib/markdown/markdown-components"
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  ArrowUpRight,
  BookOpen,
  CalendarClock,
  Check,
  ChevronDown,
  Copy,
  Database,
  Download,
  FilePenLine,
  FileText,
  Globe2,
  History,
  Loader2,
  Pencil,
  ShieldCheck,
  Star,
  Tags,
  Trash2,
} from "lucide-react"
import {
  deleteDocument,
  fetchDocument,
  fetchDocumentMarkdown,
  publishDocument,
  updateDocument,
} from "@/lib/api/documents"
import { fetchNotionConnection, pushNotionDocument } from "@/lib/api/notion-integration"
import { dropVisitedEntity, recordEntityVisit } from "@/lib/last-visited"
import { trackProjectRevisited } from "@/lib/product-events"
import { DocumentRemainingTasksPanel } from "@/components/documents/DocumentRemainingTasksPanel"
import { SetStyleNoteAction } from "@/components/bot/BotStyleSettings"
import { DocumentRevisions } from "@/components/documents/DocumentRevisions"
import { DocumentActionsMenu } from "@/components/documents/DocumentActionsMenu"
import { DocumentUnavailable, matchesDocumentContext } from "./DocumentContext"
import { ApiException, readFreshBrowserSessionUserId } from "@/lib/api/client"
import {
  DOCUMENT_SIDEBAR_STORAGE_EVENT,
  readDocumentFolderAssignments,
  readFavoriteDocumentIds,
  writeDocumentFolderAssignments,
  writeFavoriteDocumentIds,
} from "@/lib/documents/sidebarStorage"
import {
  prepareDocumentPostDraft,
  publicationValidationError,
} from "@/lib/documents/publication"
import type { DocumentDetail, DocumentMarkdownExport } from "@/types/document"
import type { NotionConnection, NotionPushResult } from "@/types/notion-integration"
import { DOCUMENT_TYPE_META, formatDocumentTime } from "@/components/documents/documentMeta"
import { tokyoDateKey } from "@/lib/me/overview"
import { SlidePreview } from "@/components/documents/SlidePreview"
import { useConfirmDialog } from "@/components/common/ConfirmDialogProvider"
import { PageLoading } from "@/components/common/PageLoading"

const menuActionClassName = "action-menu"

/** Set when the detail is shown inside DocumentPopup, which owns the open and edit state. */
type DocumentPopupControl = {
  editing: boolean
  renderEditor: (owner: string, onSaved: (document: DocumentDetail) => void) => ReactNode
  onClose: () => void
}
type DocumentDetailProps = { documentId: string; projectId?: string; popup?: DocumentPopupControl }

export function DocumentDetailClient(props: DocumentDetailProps) {
  const [revision, refresh] = useReducer(n => n + 1, 0)
  return <PrivateOwner>{owner => <OwnedDocumentDetail key={`${owner}:${props.documentId}:${props.projectId ?? ""}:${revision}`} refresh={refresh} {...props} owner={owner} />}</PrivateOwner>
}

function OwnedDocumentDetail({ documentId, projectId, owner, popup, refresh }: DocumentDetailProps & { owner: string; refresh: () => void }) {
  const protectionAction = useRef<() => void>(null)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const router = useRouter()
  const confirmDelete = useConfirmDialog()
  const [loaded, setDocument] = useState<DocumentDetail | null>(null)
  const document = loaded && matchesDocumentContext(loaded, documentId, projectId) ? loaded : null
  useProtectionExpiry(document?.unlocked_until, refresh)
  const [showRevisions, setShowRevisions] = useState(false)
  const [showReviewShare, setShowReviewShare] = useState(false)
  const [botSection, setBotSection] = useState<"request" | "history">("request")
  const requestDialogHeight = useRef(0)
  const [markdownExport, setMarkdownExport] = useState<DocumentMarkdownExport | null>(null)
  const [loading, setLoading] = useState(true)
  const [markdownLoading, setMarkdownLoading] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [closing, setClosing] = useState(false)
  const [shipping, setShipping] = useState(false)
  const [preparingForPublish, setPreparingForPublish] = useState(false)
  const [publishing, setPublishing] = useState(false)
  const [styleNotice, setStyleNotice] = useState<string | null>(null)
  const [publishError, setPublishError] = useState<string | null>(null)
  const [favorite, setFavorite] = useState(false)
  const [relatedOpen, setRelatedOpen] = useState(false)
  const readingBodyRef = useRef<HTMLElement>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const leftEditor = useRef(false)
  const isOffline = useIsOffline()
  const [markdownCopied, setMarkdownCopied] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [markdownError, setMarkdownError] = useState<string | null>(null)
  const [notionConnection, setNotionConnection] = useState<NotionConnection | null>(null)
  const [notionPushing, setNotionPushing] = useState(false)
  const [notionPushError, setNotionPushError] = useState<string | null>(null)
  const [notionPushResult, setNotionPushResult] = useState<NotionPushResult | null>(null)

  const canPushToNotion = Boolean(
    !document?.protection_enabled && document?.external_source === "notion" && document.external_id,
  )

  useEffect(() => {
    if (!canPushToNotion) return

    let active = true

    fetchNotionConnection()
      .then((connection) => {
        if (active) setNotionConnection(connection)
      })
      .catch((fetchError: unknown) => {
        console.error("[notion] failed to fetch connection", fetchError)
        if (active) setNotionConnection(null)
      })

    return () => {
      active = false
    }
  }, [canPushToNotion])

  useEffect(() => {
    let active = true

    fetchDocument(documentId, owner)
      .then((nextDocument) => {
        if (!active) return
        if (!matchesDocumentContext(nextDocument, documentId, projectId)) return
        setDocument(nextDocument)
        setError(null)
        if (nextDocument.project?.id) {
          recordEntityVisit(nextDocument.project.id, "document", nextDocument.id)
          trackProjectRevisited(nextDocument.project.id)
        }
      })
      .catch((fetchError: unknown) => {
        if (!active) return
        if (fetchError instanceof ApiException && fetchError.status === 404) {
          dropVisitedEntity("document", documentId)
          setError("ドキュメントが見つかりません。削除済みか、別ユーザーのページです。")
          return
        }

        console.error("[documents] failed to fetch document", fetchError)
        setError("ドキュメントを取得できませんでした")
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => {
      active = false
    }
  }, [documentId, owner, projectId])

  useEffect(() => {
    const syncFavorite = () => {
      setFavorite(readFavoriteDocumentIds().includes(documentId))
    }
    const timer = window.setTimeout(() => {
      syncFavorite()
    }, 0)
    window.addEventListener(DOCUMENT_SIDEBAR_STORAGE_EVENT, syncFavorite)
    window.addEventListener("storage", syncFavorite)

    return () => {
      window.clearTimeout(timer)
      window.removeEventListener(DOCUMENT_SIDEBAR_STORAGE_EVENT, syncFavorite)
      window.removeEventListener("storage", syncFavorite)
    }
  }, [documentId])

  const editing = popup?.editing ?? false
  function changeBotSection(next: "request" | "history") {
    if (next === botSection) return
    if (popup && next === "history") {
      requestDialogHeight.current = headingRef.current?.closest<HTMLElement>('[role="dialog"]')?.offsetHeight ?? 0
    }
    setBotSection(next)
  }

  // Measure before hiding the document. Long histories still scroll inside the dialog.
  useLayoutEffect(() => {
    if (botSection !== "history" || editing || showRevisions || !requestDialogHeight.current) return
    const dialog = headingRef.current?.closest<HTMLElement>('[role="dialog"]')
    if (!dialog) return
    const previousHeight = dialog.style.height
    dialog.style.height = `${requestDialogHeight.current}px`
    return () => { dialog.style.height = previousHeight }
  }, [botSection, editing, showRevisions])

  useEffect(() => {
    if (editing) { leftEditor.current = true; return }
    if (!leftEditor.current) return
    leftEditor.current = false
    headingRef.current?.focus({ preventScroll: true })
    headingRef.current?.scrollIntoView({ block: "nearest" })
  }, [editing])

  useReadingChrome(!popup && Boolean(document) && !document?.locked && document?.content_format !== "sheet" && !loading)

  // Post の Document（公開面と同じ見た目にする）では Obsidian 記法を解釈しない。
  const wikiLinks = useDocumentWikiLinks(
    Boolean(document) && document?.content_format !== "sheet" && document?.document_kind !== "post",
    document?.external_source === "obsidian" ? document.external_id : null,
  )

  if (loading) {
    return <PageLoading label="ドキュメントを読み込み中…" />
  }

  const Root = popup ? "div" : "main"
  if (!document && !error) return <DocumentUnavailable projectId={projectId} onClose={popup?.onClose} />
  if (!document || error) {
    return (
      <Root className={popup ? undefined : "mx-auto w-full max-w-4xl px-6 py-8 md:px-8"}>
        {!popup && <Link
          className="inline-flex items-center gap-2 text-sm font-semibold text-text-secondary hover:text-text-primary"
          href={projectId ? `/documents?project_id=${encodeURIComponent(projectId)}` : "/documents"}
        >
          <ArrowLeft className="h-4 w-4" />
          {projectId ? "プロジェクトのドキュメント" : "ドキュメント"}
        </Link>}
        <div className="mt-6 rounded-lg border border-status-failed/30 bg-status-failed/10 p-5 text-sm text-status-failed">
          {error ?? "ドキュメントが見つかりません"}
        </div>
      </Root>
    )
  }

  if (document.locked) return <div className="mx-auto max-w-lg px-4 py-6">
    {!popup && <Link href="/documents" className="text-sm text-text-secondary">← ドキュメント</Link>}
    <ContentProtection kind="document" id={document.id} owner={owner} enabled lockedTitle={document.title} refresh={refresh} />
  </div>

  if (document.content_format === "sheet") return <DocumentSheetClient documentId={documentId} projectId={projectId} owner={owner} embedded={Boolean(popup)} onClose={popup?.onClose} />

  if (popup?.editing) return popup.renderEditor(owner, setDocument)

  if (showRevisions && !document.protection_enabled) return (
    <DocumentRevisions id={document.id} owner={owner} onBack={() => setShowRevisions(false)} refresh={refresh} />
  )

  const meta = DOCUMENT_TYPE_META[document.document_type]
  const Icon = meta.icon
  const isPostDocument = document.document_kind === "post"
  const isPublishedPost = isPostDocument && document.publication_status === "published"
  const postsEnabled = isPostsEnabled()
  const showPostActions = postsEnabled && isPostDocument
  const postStatusLabel = !showPostActions
    ? null
    : document.publication_status === "published"
      ? "公開済み"
      : "下書き"
  const projectContextId = projectId && document.project?.id === projectId ? projectId : null
  const backHref = showPostActions
    ? "/posts/manage"
    : projectContextId
      ? `/documents?project_id=${encodeURIComponent(projectContextId)}`
      : "/documents"
  const backLabel = showPostActions ? "投稿" : projectContextId ? "プロジェクトのドキュメント" : "ドキュメント"
  const editHref = !document.protection_enabled && isPostDocument
    ? postsEnabled ? `/posts/${document.id}/edit` : null
    : projectContextId
      ? `/documents/${document.id}/edit?project_id=${encodeURIComponent(projectContextId)}`
      : `/documents/${document.id}/edit`

  async function handleDelete() {
    if (!document) return
    const confirmed = await confirmDelete({
      title: isPublishedPost && postsEnabled ? "公開済みの投稿を削除しますか？" : "このドキュメントを削除しますか？",
      description: isPublishedPost
        ? "公開ページも削除され、URLから読めなくなります。"
        : "削除したドキュメントは元に戻せません。",
    })
    if (!confirmed) return

    const documentIdToDelete = document.id
    setDeleting(true)
    setError(null)

    try {
      await deleteDocument(documentIdToDelete)
      writeFavoriteDocumentIds(readFavoriteDocumentIds().filter((id) => id !== documentIdToDelete))
      const nextAssignments = { ...readDocumentFolderAssignments() }
      delete nextAssignments[documentIdToDelete]
      writeDocumentFolderAssignments(nextAssignments)
      if (popup) popup.onClose()
      else router.push(backHref)
    } catch (deleteError) {
      console.error("[documents] failed to delete document", deleteError)
      setError("ドキュメントを削除できませんでした")
      setDeleting(false)
    }
  }

  async function handlePublish() {
    if (!postsEnabled || !document || publishing || document.publication_status === "published") return
    const validationError = publicationValidationError(document)
    if (validationError) {
      setPublishError(validationError)
      return
    }
    if (!window.confirm("この内容を自分の投稿として公開しますか？公開後はURLを知る誰でも読めます。")) return

    setPublishing(true)
    setPublishError(null)
    try {
      const result = await publishDocument(document.id)
      setDocument(result.document)
    } catch (publishError) {
      console.error("[documents] failed to publish document", publishError)
      setPublishError(
        publishError instanceof ApiException && publishError.error.message
          ? publishError.error.message
          : "公開に失敗しました",
      )
    } finally {
      setPublishing(false)
    }
  }

  async function handleToggleClosed() {
    if (!document || closing) return

    setClosing(true)
    setError(null)
    try {
      setDocument(await updateDocument(document.id, { closed: !document.closed_at }))
    } catch (closeError) {
      console.error("[documents] failed to toggle closed state", closeError)
      setError("アーカイブの状態を変更できませんでした")
    } finally {
      setClosing(false)
    }
  }

  async function handleShipOn(next: string | null) {
    if (!document || shipping) return

    setShipping(true)
    setError(null)
    try {
      setDocument(await updateDocument(document.id, { ship_on: next }))
    } catch (shipError) {
      console.error("[documents] failed to update ship_on", shipError)
      setError("今日出す日付を更新できませんでした")
    } finally {
      setShipping(false)
    }
  }

  async function handlePrepareForPublish() {
    if (!postsEnabled || !document || isPostDocument || preparingForPublish) return

    setPreparingForPublish(true)
    setPublishError(null)
    try {
      const draft = await prepareDocumentPostDraft<DocumentDetail>(document.id, updateDocument)
      router.push(`/posts/${draft.id}/edit`)
    } catch (prepareError) {
      console.error("[documents] failed to prepare document for publishing", prepareError)
      setPublishError("投稿の下書きを作成できませんでした")
    } finally {
      setPreparingForPublish(false)
    }
  }

  function handleToggleFavorite() {
    if (!document) return

    const currentIds = readFavoriteDocumentIds()
    const nextFavorite = !currentIds.includes(document.id)
    const nextIds = nextFavorite
      ? [document.id, ...currentIds]
      : currentIds.filter((id) => id !== document.id)

    writeFavoriteDocumentIds(nextIds)
    setFavorite(nextFavorite)
  }

  async function handleMarkdownExport(action: "preview" | "copy" | "download") {
    if (!document || markdownLoading || isOffline) return
    setMarkdownLoading(true)
    setMarkdownError(null)
    try {
      if (await readFreshBrowserSessionUserId() !== owner) throw new Error("owner_changed")
      const next = await fetchDocumentMarkdown(document.id, owner)
      if (!alive.current) return
      if (await readFreshBrowserSessionUserId() !== owner) throw new Error("owner_changed")
      if (!alive.current) return
      setMarkdownExport(next)
      if (action === "copy") {
        try {
          await navigator.clipboard.writeText(next.markdown)
        } catch {
          if (!alive.current) return
          if (await readFreshBrowserSessionUserId() !== owner) throw new Error("owner_changed")
          if (alive.current) setMarkdownError("コピーできませんでした。ダウンロードをお試しください。")
          return
        }
        if (alive.current) setMarkdownCopied(true)
        window.setTimeout(() => { if (alive.current) setMarkdownCopied(false) }, 1600)
      } else if (action === "download") {
        const url = URL.createObjectURL(new Blob([next.markdown], { type: "text/markdown;charset=utf-8" }))
        try {
          const anchor = window.document.createElement("a")
          anchor.href = url
          anchor.download = next.filename
          window.document.body.append(anchor)
          anchor.click()
          anchor.remove()
        } finally { window.setTimeout(() => URL.revokeObjectURL(url), 1000) }
      }
    } catch {
      if (alive.current) {
        setMarkdownExport(null)
        setMarkdownError("Markdownを書き出せませんでした。接続とログイン状態を確認し、本人のドキュメントを開き直してください。")
      }
    } finally {
      if (alive.current) setMarkdownLoading(false)
    }
  }

  async function handlePushToNotion() {
    if (!document || notionPushing || !notionConnection?.connected || !notionConnection.sync_enabled) {
      return
    }

    setNotionPushing(true)
    setNotionPushError(null)

    try {
      setNotionPushResult(await pushNotionDocument(document.id))
    } catch (pushError) {
      console.error("[notion] failed to push document", pushError)
      if (pushError instanceof ApiException && pushError.error.code === "notion_push_conflict") {
        setNotionPushError(
          pushError.error.message ||
            "Notion と ReNote の内容が競合しています。どちらか一方の内容を揃えてから再度お試しください。",
        )
      } else {
        setNotionPushError(
          pushError instanceof ApiException && pushError.error.message
            ? pushError.error.message
            : "Notion への反映に失敗しました",
        )
      }
    } finally {
      setNotionPushing(false)
    }
  }

  return (
    <Root className={popup ? undefined : "mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 sm:py-8 md:px-8"}>
      <div className={`flex flex-col gap-3 sm:flex-row sm:items-center ${popup ? "sm:justify-end" : "sm:justify-between"}`}>
        {!popup && <Link className="inline-flex items-center gap-2 text-sm font-semibold text-text-secondary hover:text-text-primary" href={backHref}>
          <ArrowLeft className="h-4 w-4" />
          {backLabel}
        </Link>}
        <div className="flex min-w-0 flex-col items-start gap-2 sm:items-end">
          <div className="flex w-full flex-wrap items-center justify-end gap-2">
            {editHref && (
              <Link className="action-secondary action-compact shrink-0" href={editHref}>
                <Pencil aria-hidden className="h-4 w-4" />
                編集
              </Link>
            )}
            {!document.protection_enabled && showPostActions && document.publication_status !== "published" && (
              <button
                aria-busy={publishing}
                className="action-primary shrink-0"
                disabled={publishing || isOffline}
                title={isOffline ? OFFLINE_ACTION_REASON : undefined}
                onClick={() => void handlePublish()}
                type="button"
              >
                <ActionLabel busy={publishing} pendingText="公開中…" icon={<Globe2 aria-hidden className="h-4 w-4" />}>承認して公開</ActionLabel>
              </button>
            )}
            <DocumentActionsMenu>
              {canShareForReview(document) && (
                <button type="button" className={menuActionClassName} onClick={() => setShowReviewShare(true)}>
                  <Globe2 aria-hidden className="size-4 shrink-0" />確認用リンクを共有
                </button>
              )}
              {!document.protection_enabled && (
                <button type="button" className={menuActionClassName} onClick={() => setShowRevisions(true)}>
                  <History aria-hidden className="size-4 shrink-0" />変更履歴
                </button>
              )}
              {document.publication_status === "published"
                ? <p className="px-3 py-2 text-xs text-text-muted">公開中のドキュメントは保護できません。</p>
                : <button type="button" className={menuActionClassName}
                onClick={() => protectionAction.current?.()}>
                <ShieldCheck aria-hidden className="size-4 shrink-0" />
                {document.protection_enabled ? "保護を解除" : "暗号化して保護"}
              </button>}
              {!document.protection_enabled && <SetStyleNoteAction owner={owner} documentId={document.id} className={menuActionClassName} onNotice={setStyleNotice} />}
              <button
                aria-pressed={favorite}
                className={menuActionClassName}
                onClick={handleToggleFavorite}
                type="button"
              >
                <Star aria-hidden className={`h-4 w-4 shrink-0 ${favorite ? "fill-current" : ""}`} />
                {favorite ? "お気に入りを解除" : "お気に入りに追加"}
              </button>
              {showPostActions && document.publication_status === "published" && document.slug ? (
                <Link
                  className={menuActionClassName}
                  href={"/p/" + document.slug}
                  target="_blank"
                >
                  <Globe2 aria-hidden className="h-4 w-4 shrink-0" />
                  公開ページを開く
                </Link>
              ) : postsEnabled && !document.protection_enabled && !isPostDocument && (
                <button
                  className={menuActionClassName}
                  disabled={preparingForPublish || isOffline}
                  title={isOffline ? OFFLINE_ACTION_REASON : undefined}
                  onClick={() => void handlePrepareForPublish()}
                  type="button"
                >
                  {preparingForPublish ? <Loader2 className="h-4 w-4 shrink-0 animate-spin" /> : <Globe2 aria-hidden className="h-4 w-4 shrink-0" />}
                  投稿を作成
                </button>
              )}
              {postsEnabled && !isPostDocument && (
                <Link className={menuActionClassName} href="/posts/manage">
                  <FilePenLine aria-hidden className="h-4 w-4 shrink-0" />
                  <span>
                    <span className="block">仕上げて出す</span>
                    <span className="mt-0.5 block text-xs font-normal text-text-muted">投稿の下書きを管理</span>
                  </span>
                </Link>
              )}
              {!isPostDocument && (
                <button
                  className={menuActionClassName}
                  disabled={closing || isOffline}
                  title={isOffline ? OFFLINE_ACTION_REASON : undefined}
                  onClick={() => void handleToggleClosed()}
                  type="button"
                >
                  {closing ? <Loader2 className="h-4 w-4 shrink-0 animate-spin" /> : document.closed_at ? <ArchiveRestore aria-hidden className="h-4 w-4 shrink-0" /> : <Archive aria-hidden className="h-4 w-4 shrink-0" />}
                  <span>
                    <span className="block">{document.closed_at ? "アーカイブを解除" : "アーカイブする"}</span>
                    <span className="mt-0.5 block text-xs font-normal text-text-muted">
                      {document.closed_at ? "通常のドキュメント一覧に戻します" : "内容を残したまま、通常の一覧から外します"}
                    </span>
                  </span>
                </button>
              )}
              <div className="mt-1 border-t border-border-default pt-1">
                <button
                  aria-busy={deleting}
                  className="action-menu-danger"
                  disabled={deleting || isOffline}
                  title={isOffline ? OFFLINE_ACTION_REASON : undefined}
                  onClick={handleDelete}
                  type="button"
                >
                  <ActionLabel busy={deleting} pendingText="削除中…" icon={<Trash2 aria-hidden className="h-4 w-4 shrink-0" />}>削除</ActionLabel>
                </button>
              </div>
            </DocumentActionsMenu>
          </div>
          {isOffline ? (
            <p className="text-xs text-text-muted" role="status">{OFFLINE_ACTION_REASON}</p>
          ) : null}
          {styleNotice && <p role="status" className="text-sm leading-6">{styleNotice} <Link href="/settings/bots" className="text-brand underline">Bot接続の設定</Link></p>}
          {publishError && (
            <p
              className="max-w-md rounded-md border border-status-failed/30 bg-status-failed/10 px-3 py-2 text-left text-sm text-status-failed"
              role="alert"
            >
              {publishError}
            </p>
          )}
        </div>
      </div>

      <div className={`mt-6 grid min-w-0 gap-6${botSection === "history" ? "" : " lg:grid-cols-[minmax(0,1fr)_320px]"}`}>
        <article className="min-w-0">
          <header className="border-b border-border-default pb-6">
            <div className="flex flex-wrap items-center gap-2">
              <span className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-semibold ${meta.className}`}>
                <Icon className="h-3.5 w-3.5" />
                {meta.label}
              </span>
              {showPostActions && (
                <span className="rounded-md border border-border-default px-2 py-1 text-[10px] font-semibold text-text-muted">
                  {document.publication_status === "published" ? "公開済み" : "公開前プレビュー"}
                </span>
              )}
              {postStatusLabel && (
                <span className={`rounded-md border px-2 py-1 text-[10px] font-semibold ${document.publication_status === "published" ? "border-brand/40 text-brand" : "border-sky-400/30 text-sky-200"}`}>
                  {postStatusLabel}
                </span>
              )}
              {!isPostDocument && document.closed_at && (
                <span className="inline-flex items-center gap-1 rounded-md border border-border-default px-2 py-1 text-xs text-text-muted">
                  <Archive aria-hidden className="h-3.5 w-3.5" />
                  アーカイブ済み
                </span>
              )}
              <time className="text-xs font-semibold text-text-muted">
                {formatDocumentTime(document.published_at ?? document.generated_at)}
              </time>
            </div>
            <h1 className={`mt-5 break-words font-semibold leading-tight text-text-primary outline-none ${popup ? "text-2xl sm:text-3xl" : "text-3xl sm:text-4xl"}`} ref={headingRef} tabIndex={-1}>
              {document.title}
            </h1>
            <p className="mt-3 max-w-2xl text-sm leading-6 text-text-secondary">
              {showPostActions
                ? document.publication_status === "published"
                  ? "公開済みの投稿です。編集内容は公開ページにも反映されます。"
                  : "この画面で公開前の本文を確認し、問題なければ「承認して公開」します。"
                : isPublishedPost
                  ? "このドキュメントは現在公開中です。"
                  : "保存した内容を、あとで使える正本として確認します。"}
            </p>
          </header>
          {document.publication_status !== "published" && <ContentProtection kind="document" id={document.id}
            owner={owner} menuAction={protectionAction} enabled={document.protection_enabled} refresh={refresh} />}
          {!document.protection_enabled && !document.closed_at && !document.offline_pending && botSection !== "history" &&
            <AppSummary key={document.updated_at} owner={owner} kind="document" id={document.id} projectId={document.project?.id ?? null} />}
          {!document.protection_enabled && <BotRequestPanel sourceId={document.id} sourceKind="document" section={botSection} onSectionChange={changeBotSection} />}

          <div hidden={botSection === "history"}>
          {document.slide_url && (
            <div className="pt-8">
              <SlidePreview url={document.slide_url} />
            </div>
          )}

          {canShareForReview(document) && (
            <DocumentReviewControls id={document.id} owner={owner} markdown={document.body}
              shareOpen={showReviewShare} onShareClose={() => setShowReviewShare(false)} />
          )}
          <section className="py-6 md:py-8">
            <div className="hidden items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-text-muted md:flex">
              <FileText className="h-4 w-4" />
              ドキュメント本文
            </div>
            <section aria-label="本文" ref={readingBodyRef}>
              <ReviewMarkdown density={PUBLISHED_MARKDOWN_DENSITY} markdown={document.body}
                obsidian={wikiLinks}
              />
            </section>
            <ReadingToc bodyRef={readingBodyRef} contentKey={document.body} inDialog={Boolean(popup)} />
          </section>
          </div>
        </article>

        <button
          hidden={botSection === "history"}
          aria-expanded={relatedOpen}
          className="inline-flex h-11 w-full items-center justify-between rounded-md border border-border-default px-4 text-sm font-semibold text-text-secondary transition-colors hover:bg-hover hover:text-text-primary lg:hidden"
          onClick={() => setRelatedOpen((open) => !open)}
          type="button"
        >
          関連情報
          <ChevronDown aria-hidden className={`h-4 w-4 transition-transform ${relatedOpen ? "rotate-180" : ""}`} />
        </button>
        <aside hidden={botSection === "history"} className={`${relatedOpen ? "mt-4 " : "hidden "}min-w-0 space-y-4 lg:mt-0 lg:block`}>
          <section hidden={isPostDocument && !postsEnabled} className="rounded-md border border-border-default bg-card p-4">
            <p className="text-sm font-semibold text-text-primary">今日出す</p>
            <p className="mt-1 text-xs leading-5 text-text-muted">
              {document.ship_on ? `予定日 ${document.ship_on}` : "未設定（ホームの今日欄には出ません）"}
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                aria-busy={shipping}
                className="action-primary action-compact"
                disabled={shipping}
                onClick={() => void handleShipOn(tokyoDateKey(new Date()))}
                type="button"
              >
                <ActionLabel busy={shipping} pendingText="保存中…" icon={<CalendarClock className="h-4 w-4" />}>今日にする</ActionLabel>
              </button>
              {document.ship_on && (
                <button
                  className="action-secondary action-compact"
                  disabled={shipping}
                  onClick={() => void handleShipOn(null)}
                  type="button"
                >
                  クリア
                </button>
              )}
            </div>
          </section>
          {postsEnabled && document.publication_status !== "published" && (
            <section className="rounded-md border border-brand/30 bg-brand-muted/30 p-4">
              <p className="text-sm font-semibold text-text-primary">公開の確認</p>
              <p className="mt-2 text-xs leading-5 text-text-secondary">
                公開にはプロジェクトと本文が必要です。プロジェクトや作業内容は公開されず、本文と著者プロフィールだけが公開されます。
              </p>
            </section>
          )}
          <DetailPanel icon={BookOpen} title="来歴">
            <div className="space-y-3">
              <LineageStep label="作成元" value={document.source_task ? "委託の成果" : "自分で作成"} />
              {document.source_task ? (
                <div className="min-w-0 border-t border-border-default pt-3">
                  <p className="text-xs font-semibold text-text-muted">元の委託</p>
                  <Link
                    className="mt-1 block truncate text-sm font-semibold text-text-primary hover:text-brand"
                    href={`/tasks/${document.source_task.id}`}
                  >
                    {document.source_task.title}
                  </Link>
                  <p className="mt-1 break-words text-xs leading-5 text-text-muted">
                    {document.source_task.status} / {document.source_task.delegation_type}
                    {document.source_task.approved_at ? ` / 承認 ${formatDocumentTime(document.source_task.approved_at)}` : ""}
                  </p>
                </div>
              ) : (
                <LineageStep label="元の委託" value="なし" />
              )}
            </div>
          </DetailPanel>

          <DocumentRemainingTasksPanel projectId={document.project?.id} />

          <details className="min-w-0 rounded-md border border-border-default bg-card px-4 py-3">
            <summary className="cursor-pointer text-sm font-semibold text-text-primary">
              プロパティ
            </summary>
            <div className="mt-4 grid gap-2 text-sm">
              <PropertyLine icon={Tags} label="種別" value={meta.label} />
              <PropertyLine
                icon={CalendarClock}
                label="保存日時"
                value={formatDocumentTime(document.generated_at)}
              />
              <PropertyLine
                icon={CalendarClock}
                label="今日出す"
                value={document.ship_on ?? "未設定"}
              />
              <PropertyLine
                icon={BookOpen}
                label="プロジェクト"
                value={document.project ? document.project.name : "未設定"}
              />
              <PropertyLine
                icon={BookOpen}
                label="保存先"
                value={document.project ? "プロジェクトに接続" : "プライベート"}
              />
            </div>
          </details>

          {canPushToNotion && (
            <details className="min-w-0 rounded-md border border-border-default bg-card px-4 py-3">
              <summary className="cursor-pointer text-sm font-semibold text-text-primary">
                Notion 連携
              </summary>
              <p className="mt-3 text-sm leading-6 text-text-secondary">
                ReNote の正本を、紐づく Notion page へ外部コピーとして反映します。
              </p>
              {!notionConnection?.connected || !notionConnection.sync_enabled ? (
                <p className="mt-3 rounded-md border border-border-default bg-primary px-3 py-3 text-sm text-text-muted">
                  Notion 未接続、または同期 OFF です。{" "}
                  <Link className="font-semibold text-brand hover:text-brand-hover" href="/settings/notion">
                    設定の Notion 連携
                  </Link>
                  から接続してください。
                </p>
              ) : (
                <button
                  aria-busy={notionPushing}
                  className="action-primary mt-4"
                  disabled={notionPushing}
                  onClick={() => void handlePushToNotion()}
                  type="button"
                >
                  <ActionLabel busy={notionPushing} pendingText="反映中…" icon={<Database aria-hidden className="h-4 w-4" />}>Notion に反映</ActionLabel>
                </button>
              )}
              {notionPushError && (
                <p className="mt-3 rounded-md border border-status-failed/30 bg-status-failed/10 px-3 py-2 text-sm text-status-failed">
                  {notionPushError}
                </p>
              )}
              {notionPushResult?.notion_url && (
                <a
                  className="mt-3 inline-flex items-center gap-2 text-sm font-semibold text-brand transition-colors hover:text-brand-hover"
                  href={notionPushResult.notion_url}
                  rel="noreferrer"
                  target="_blank"
                >
                  Notion で開く
                  <ArrowUpRight aria-hidden className="h-4 w-4" />
                </a>
              )}
            </details>
          )}

          <details className="min-w-0 rounded-md border border-border-default bg-card px-4 py-3">
            <summary className="cursor-pointer text-sm font-semibold text-text-primary">
              Markdownを書き出す
            </summary>
            <p className="mt-3 text-xs leading-6 text-text-secondary">保存済みの内容を書き出します。NotionにはPC・Web版の「設定 → インポート → Text &amp; Markdown」から取り込めます。</p>
            <button
              aria-busy={markdownLoading}
              className="action-secondary mt-4"
              disabled={markdownLoading || isOffline}
              onClick={() => void handleMarkdownExport("preview")}
              type="button"
            >
              <ActionLabel busy={markdownLoading} pendingText="読み込み中…" icon={<FileText className="h-4 w-4" />}>Markdownを表示</ActionLabel>
            </button>
            {markdownError && (
              <p role="alert" className="mt-3 rounded-md border border-status-failed/30 bg-status-failed/10 px-3 py-2 text-sm text-status-failed">
                {markdownError}
              </p>
            )}
            {markdownExport && (
              <div className="mt-4">
                <p className="break-words text-xs font-semibold text-text-muted">{markdownExport.filename}</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <button
                    className="action-secondary"
                    disabled={markdownLoading || isOffline}
                    onClick={() => void handleMarkdownExport("copy")}
                    type="button"
                  >
                    {markdownCopied ? (
                      <Check className="h-3.5 w-3.5" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    {markdownCopied ? "コピー済み" : "コピー"}
                  </button>
                  <button
                    className="action-secondary"
                    disabled={markdownLoading || isOffline}
                    onClick={() => void handleMarkdownExport("download")}
                    type="button"
                  >
                    <Download className="h-3.5 w-3.5" />
                    ダウンロード
                  </button>
                </div>
                <pre className="mt-3 max-h-[320px] overflow-auto rounded-md border border-border-default bg-primary p-3 text-xs leading-5 text-text-secondary">
                  {markdownExport.markdown}
                </pre>
              </div>
            )}
          </details>
        </aside>
      </div>
    </Root>
  )
}

function DetailPanel({
  children,
  icon: Icon,
  title,
}: {
  children: ReactNode
  icon: typeof BookOpen
  title: string
}) {
  return (
    <section className="min-w-0 rounded-md border border-border-default bg-card p-4">
      <div className="mb-3 flex items-center gap-2">
        <Icon className="h-4 w-4 text-text-secondary" />
        <h2 className="text-sm font-semibold text-text-primary">{title}</h2>
      </div>
      {children}
    </section>
  )
}

function LineageStep({ label, value }: { label: string; value: string }) {
  return (
    <div className="border-t border-border-default pt-3 first:border-t-0 first:pt-0">
      <p className="text-xs font-semibold text-text-muted">{label}</p>
      <p className="mt-1 line-clamp-2 break-words text-sm leading-6 text-text-secondary">{value}</p>
    </div>
  )
}

function PropertyLine({
  icon: Icon,
  label,
  value,
}: {
  icon: typeof Tags
  label: string
  value: string
}) {
  return (
    <div className="grid gap-2 py-1 md:grid-cols-[120px_minmax(0,1fr)]">
      <div className="flex items-center gap-2 text-text-muted">
        <Icon className="h-4 w-4" />
        {label}
      </div>
      <p className="break-words font-semibold text-text-primary">{value}</p>
    </div>
  )
}
