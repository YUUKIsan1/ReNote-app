"use client"

import { ProtectionBadge } from "@/components/security/ProtectionBadge"

import { ActionLabel } from "@/components/common/ActionFeedback"
import Link from "next/link"
import { useEffect, useState } from "react"
import { Clock, Pencil, Sparkles, Trash2, Presentation, FileText } from "lucide-react"
import { deleteDocument, fetchDocuments } from "@/lib/api/documents"
import type { DocumentItem } from "@/types/document"
import { formatDocumentTime } from "@/components/documents/documentMeta"
import { useConfirmDialog } from "@/components/common/ConfirmDialogProvider"
import { PostsWorkspaceHeader } from "@/components/posts/PostsWorkspaceHeader"

export function PostDraftsClient({ returnHref }: { returnHref?: string }) {
  const confirmDelete = useConfirmDialog()
  const [documents, setDocuments] = useState<DocumentItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)

  useEffect(() => {
    let active = true

    fetchDocuments({ document_kind: "post" })
      .then((items) => {
        if (!active) return
        setDocuments(items)
        setError(null)
      })
      .catch((fetchError: unknown) => {
        if (!active) return
        console.error("[posts] failed to fetch post drafts", fetchError)
        setError("投稿を取得できませんでした")
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => {
      active = false
    }
  }, [])

  const drafts = documents.filter((document) => document.publication_status !== "published")
  async function handleDelete(document: DocumentItem) {
    const confirmed = await confirmDelete({
      title: "投稿下書きを削除しますか？",
      description: "削除した投稿下書きは元に戻せません。",
    })
    if (!confirmed) return

    setDeletingId(document.id)
    setError(null)
    try {
      await deleteDocument(document.id)
      setDocuments((current) => current.filter((item) => item.id !== document.id))
    } catch (deleteError) {
      console.error("[posts] failed to delete post", deleteError)
      setError("投稿を削除できませんでした")
    } finally {
      setDeletingId(null)
    }
  }

  return (
    <main className="mx-auto flex w-full max-w-6xl flex-col px-5 py-6 md:px-8">
      <PostsWorkspaceHeader backHref={returnHref} view="drafts" />

      {error && (
        <div className="mt-4 rounded-lg border border-status-failed/30 bg-status-failed/10 p-4 text-sm text-status-failed">
          {error}
        </div>
      )}

      <section aria-label="投稿の下書き" className="mt-5">
        {loading ? (
          <div className="space-y-1.5">
            {[0, 1, 2, 3].map((item) => (
              <div className="h-20 rounded-md border border-border-default bg-card" key={item} />
            ))}
          </div>
        ) : (
          <PostDraftList
            deletingId={deletingId}
            items={drafts}
            onDelete={handleDelete}
          />
        )}
      </section>
    </main>
  )
}

function PostDraftList({
  items,
  deletingId,
  onDelete,
}: {
  items: DocumentItem[]
  deletingId: string | null
  onDelete: (document: DocumentItem) => void
}) {
  return (
    <div>
      {items.length === 0 ? (
        <EmptyPostDrafts />
      ) : (
        <div className="space-y-1.5">
          {items.map((document) => (
            <PostCard
              deleting={deletingId === document.id}
              document={document}
              key={document.id}
              onDelete={() => onDelete(document)}
            />
          ))}
        </div>
      )}
    </div>
  )
}

function EmptyPostDrafts() {
  return (
    <div className="grid place-items-center px-6 py-16 text-center">
      <div className="grid h-12 w-12 place-items-center rounded-lg bg-brand-muted text-brand">
        <Sparkles className="h-5 w-5" />
      </div>
      <h2 className="mt-4 text-base font-semibold text-text-primary">下書きはありません</h2>
      <p className="mt-2 max-w-md text-sm leading-6 text-text-muted">
        まずは投稿を作成して原稿を始めてください。
      </p>
    </div>
  )
}

function PostCard({
  document,
  deleting,
  onDelete,
}: {
  document: DocumentItem
  deleting: boolean
  onDelete: () => void
}) {
  const isSlide = document.post_format === "slide"

  return (
    <div className="grid min-h-20 items-center gap-3 rounded-md border border-border-default bg-card px-3 py-3 sm:grid-cols-[auto_minmax(0,1fr)_auto]">
      <div className="grid h-9 w-9 place-items-center rounded-md border border-brand/30 bg-brand-muted text-brand">
        {isSlide ? <Presentation className="h-4 w-4" /> : <FileText className="h-4 w-4" />}
      </div>
      <div className="min-w-0">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h2 className="min-w-0 truncate text-sm font-semibold leading-5 text-text-primary">
            {document.title}
          </h2>
          <span className="shrink-0 rounded-md border border-border-default px-1.5 py-0.5 text-[10px] font-semibold text-text-muted">
            {isSlide ? "スライド" : "テキスト"}
          </span>
        </div>
        <p className="mt-1 line-clamp-2 text-xs leading-5 text-text-secondary">
          {document.protection_enabled ? <ProtectionBadge /> : document.excerpt || "本文はまだありません"}
        </p>
        {(document.tags?.length ?? 0) > 0 && (
          <div className="mt-2 flex flex-wrap gap-1">
            {document.tags?.map((tag) => (
              <span className="rounded-full border border-border-default px-1.5 py-0.5 text-[10px] text-text-muted" key={tag}>
                #{tag}
              </span>
            ))}
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2 text-xs text-text-muted">
        <span className="inline-flex shrink-0 items-center gap-1.5">
          <Clock className="h-3.5 w-3.5" />
          <time>{formatDocumentTime(document.generated_at)}</time>
        </span>
        <Link
          className="action-secondary action-compact"
          href={document.protection_enabled ? `/documents/${document.id}` : `/posts/${document.id}/edit`}
        >
          <Pencil className="h-3.5 w-3.5" />
          {document.protection_enabled ? "開く" : "編集"}
        </Link>
        {!document.protection_enabled && <button
          aria-busy={deleting}
          className="action-danger"
          disabled={deleting}
          onClick={onDelete}
          type="button"
        >
          <ActionLabel busy={deleting} pendingText="削除中…" icon={<Trash2 className="h-3.5 w-3.5" />}>削除</ActionLabel>
        </button>}
      </div>
    </div>
  )
}
