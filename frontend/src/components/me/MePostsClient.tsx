"use client"

import { ProtectionBadge } from "@/components/security/ProtectionBadge"

import { ActionSpinner } from "@/components/common/ActionFeedback"
import Link from "next/link"
import { useEffect, useMemo, useState } from "react"
import { ChevronRight, FileText, Presentation, Trash2 } from "lucide-react"
import { ChannelScreenHeader } from "@/components/channels/ChannelScreenHeader"
import { PageLoading } from "@/components/common/PageLoading"
import { useConfirmDialog } from "@/components/common/ConfirmDialogProvider"
import { deleteDocument, fetchDocuments } from "@/lib/api/documents"
import { formatActivityWhen } from "@/lib/me/overview"
import type { DocumentItem } from "@/types/document"

type PostFilter = "all" | "published" | "draft"

export function MePostsClient() {
  const [documents, setDocuments] = useState<DocumentItem[]>([])
  const [filter, setFilter] = useState<PostFilter>("all")
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const confirmDelete = useConfirmDialog()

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
        setError("投稿を取得できませんでした")
        console.error("[me] failed to fetch posts", fetchError)
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [])

  const published = documents.filter((document) => document.publication_status === "published")
  const drafts = documents.filter((document) => document.publication_status !== "published")
  async function handleDelete(document: DocumentItem) {
    const isPublished = document.publication_status === "published"
    const confirmed = await confirmDelete({
      title: isPublished ? "公開済みの投稿を削除しますか？" : "投稿下書きを削除しますか？",
      description: isPublished
        ? "公開ページも削除され、URLから読めなくなります。"
        : "削除した投稿下書きは元に戻せません。",
    })
    if (!confirmed) return

    setDeletingId(document.id)
    setError(null)
    try {
      await deleteDocument(document.id)
      setDocuments((current) => current.filter((item) => item.id !== document.id))
    } catch (deleteError) {
      console.error("[me] failed to delete post", deleteError)
      setError("投稿を削除できませんでした")
    } finally {
      setDeletingId(null)
    }
  }

  const visible = useMemo(() => {
    if (filter === "published") return published
    if (filter === "draft") return drafts
    return documents
  }, [documents, drafts, filter, published])

  if (loading) {
    return <PageLoading label="投稿を読み込み中…" />
  }

  return (
    <main className="mx-auto w-full max-w-xl px-5 py-6 sm:py-8">
      <ChannelScreenHeader
        backHref="/me"
        backLabel="マイページ"
        description="知見を見返し、編集へ進めます"
        title="自分の投稿"
      />

      {error ? <p className="mt-4 text-sm text-status-failed">{error}</p> : null}

      <div className="mt-5 flex flex-wrap gap-2">
        <FilterChip active={filter === "all"} label="すべて" onClick={() => setFilter("all")} />
        <FilterChip active={filter === "published"} label={`公開 ${published.length}`} onClick={() => setFilter("published")} />
        <FilterChip active={filter === "draft"} label={`下書き ${drafts.length}`} onClick={() => setFilter("draft")} />
      </div>

      {visible.length === 0 ? (
        <p className="mt-6 rounded-xl border border-dashed border-border-default bg-card px-4 py-8 text-center text-sm text-text-muted">
          この条件の投稿はまだありません
        </p>
      ) : (
        <div className="mt-5 grid gap-2">
          {visible.map((document) => {
            const publishedPost = document.publication_status === "published"
            const href = document.protection_enabled ? `/documents/${document.id}` :
              publishedPost && document.slug ? `/p/${document.slug}?from=me` : `/posts/${document.id}/edit`
            const Icon = document.post_format === "slide" ? Presentation : FileText
            const when = document.published_at || document.generated_at
            return (
              <div
                className="flex items-start gap-3 rounded-xl border border-border-default bg-card px-4 py-4"
                key={document.id}
              >
              <Link
                className="flex min-w-0 flex-1 items-start gap-3 transition-colors hover:opacity-90"
                href={href}
              >
                <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-primary text-text-secondary">
                  <Icon aria-hidden className="h-4 w-4" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-bold text-text-primary">{document.title || "無題の投稿"}</span>
                  <span className="mt-1 block text-xs text-text-muted">
                    {document.post_format === "slide" ? "スライド" : "テキスト"}
                    {" · "}
                    {publishedPost ? "公開" : "下書き"}
                    {when ? ` · ${formatActivityWhen(when)}` : ""}
                  </span>
                  {document.excerpt ? (
                    <span className="mt-1 block line-clamp-2 text-xs leading-5 text-text-secondary">{document.excerpt}</span>
                  ) : null}
                  {document.protection_enabled ? <ProtectionBadge /> : publishedPost ? (
                    <span className="mt-1 block text-xs text-text-muted">公開ページを開く</span>
                  ) : (
                    <span className="mt-1 block text-xs text-text-muted">あとで編集して公開</span>
                  )}
                </span>
                <ChevronRight aria-hidden className="mt-1 h-4 w-4 text-text-muted" />
              </Link>
                {!document.protection_enabled && <button
                  aria-busy={deletingId === document.id}
                  aria-label="この投稿を削除"
                  className="action-icon-danger shrink-0"
                  disabled={deletingId === document.id}
                  onClick={() => void handleDelete(document)}
                  type="button"
                >
                  {deletingId === document.id ? <ActionSpinner /> : <Trash2 className="h-4 w-4" />}
                </button>}
              </div>
            )
          })}
        </div>
      )}
    </main>
  )
}

function FilterChip({
  active,
  label,
  onClick,
}: {
  active: boolean
  label: string
  onClick: () => void
}) {
  return (
    <button
      className={`inline-flex h-8 items-center rounded-full px-3 text-xs font-semibold transition-colors ${
        active ? "bg-brand text-brand-foreground" : "border border-border-default text-text-secondary hover:bg-hover hover:text-text-primary"
      }`}
      onClick={onClick}
      type="button"
    >
      {label}
    </button>
  )
}
