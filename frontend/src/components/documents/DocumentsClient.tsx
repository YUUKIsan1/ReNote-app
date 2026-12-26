"use client"

import { ProtectionBadge } from "@/components/security/ProtectionBadge"

import { ActionLabel, RetryLabel } from "@/components/common/ActionFeedback"
import Link from "next/link"
import { Table2 } from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import { Archive, ArrowRight, BookOpen, Clock, Presentation, Search, Sparkles } from "lucide-react"
import { SheetCreateLink } from "@/components/sheets/SheetCreateLink"
import { DocumentCreateLink } from "@/components/documents/DocumentCreateLink"
import { fetchDocumentPage } from "@/lib/api/documents"
import { useDocumentListRevision } from "@/lib/documents/events"
import type { DocumentFilters, DocumentItem, DocumentType } from "@/types/document"
import { DOCUMENT_TYPE_META, DOCUMENT_TYPE_OPTIONS, formatDocumentTime } from "@/components/documents/documentMeta"

export function DocumentsClient({ embedded = false, projectId = "" }: { embedded?: boolean; projectId?: string }) {
  const [documents, setDocuments] = useState<DocumentItem[]>([])
  const [query, setQuery] = useState("")
  const [type, setType] = useState<DocumentType | "">("")
  const [closedFilter, setClosedFilter] = useState<"exclude" | "only" | "include">("exclude")
  const [loadedFilters, setLoadedFilters] = useState<DocumentFilters | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [refreshFailed, setRefreshFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)

  const generation = useRef({ value: 0 })
  const revision = useDocumentListRevision()
  const shown = useRef<{ filters: DocumentFilters | null; count: number }>({ filters: null, count: 0 })
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [moreError, setMoreError] = useState<string | null>(null)

  const filters = useMemo<DocumentFilters>(
    () => ({ q: query, type, document_kind: "knowledge", project_id: projectId, closed: closedFilter, limit: 50 }),
    [closedFilter, projectId, query, type],
  )
  const loading = loadedFilters !== filters
  useEffect(() => {
    let active = true
    const requestState = generation.current
    const currentGeneration = ++requestState.value
    // After an edit in the popup, re-read as many rows as were on screen so the scroll position holds.
    const keep = shown.current.filters === filters ? shown.current.count : 0
    async function readShownPages() {
      const page = await fetchDocumentPage(filters)
      while (active && page.next_cursor && page.documents.length < keep) {
        const next = await fetchDocumentPage({ ...filters, cursor: page.next_cursor })
        page.documents = [...page.documents, ...next.documents.filter((document) => !page.documents.some((item) => item.id === document.id))]
        page.next_cursor = next.next_cursor
      }
      return page
    }
    const timer = window.setTimeout(() => {
      readShownPages()
        .then((nextDocuments) => {
          if (!active) return
          setDocuments(nextDocuments.documents)
          setNextCursor(nextDocuments.next_cursor ?? null)
          setLoadingMore(false)
          setMoreError(null)
          setError(null)
          setRefreshFailed(false)
        })
        .catch((fetchError: unknown) => {
          if (!active) return
          console.error("[documents] failed to fetch documents", fetchError)
          if (keep > 0) {
            setLoadingMore(false)
            setRefreshFailed(true)
            return
          }
          setDocuments([])
          setRefreshFailed(false)
          setError("ドキュメントを取得できませんでした")
        })
        .finally(() => {
          if (active) setLoadedFilters(filters)
        })
    }, query ? 180 : 0)

    return () => {
      active = false
      if (requestState.value === currentGeneration) requestState.value++
      window.clearTimeout(timer)
    }
  }, [filters, query, revision, attempt])
  useEffect(() => { shown.current = { filters: loadedFilters, count: documents.length } }, [documents, loadedFilters])

  async function loadMore() {
    if (!nextCursor || loadingMore || loading) return
    const currentGeneration = generation.current.value
    setLoadingMore(true)
    setMoreError(null)
    try {
      const page = await fetchDocumentPage({ ...filters, cursor: nextCursor })
      if (generation.current.value !== currentGeneration) return
      setDocuments((current) => [...current, ...page.documents.filter((document) => !current.some((item) => item.id === document.id))])
      setNextCursor(page.next_cursor ?? null)
    } catch {
      if (generation.current.value === currentGeneration) setMoreError("追加のドキュメントを読み込めませんでした")
    } finally {
      if (generation.current.value === currentGeneration) setLoadingMore(false)
    }
  }

  return (
    <div className={embedded ? "w-full" : "mx-auto flex w-full max-w-7xl flex-col px-6 py-8 md:px-8"}>
      {!embedded && <header className="border-b border-border-default pb-5">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div className="min-w-0">
            <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-text-muted">
              ドキュメント
            </p>
            <h1 className="mt-2 text-3xl font-semibold text-text-primary">ドキュメント</h1>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-text-secondary">
              作成したドキュメントを検索し、内容を見比べながら開けます。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link
              className="action-secondary shrink-0"
              href={projectId ? `/documents/import?project_id=${projectId}` : "/documents/import"}
            >
              Obsidian から取り込む
            </Link>
            <SheetCreateLink projectId={projectId} openImport className="action-secondary min-h-11 w-full sm:w-auto">
              CSV・スプシから取り込む
            </SheetCreateLink>
            <DocumentCreateLink projectId={projectId} />
          </div>
        </div>
      </header>}

      <section className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <label className="flex h-11 items-center gap-3 rounded-lg border border-border-default bg-card px-3 text-sm text-text-muted focus-within:border-brand/50 focus-within:ring-2 focus-within:ring-brand/20">
          <Search className="h-4 w-4 shrink-0" />
          <input
            className="min-w-0 flex-1 bg-transparent text-sm text-text-primary outline-none placeholder:text-text-muted"
            onChange={(event) => setQuery(event.target.value)}
            placeholder="タイトルや本文から探す..."
            type="search"
            value={query}
          />
        </label>
        <label className="flex h-11 items-center gap-2 rounded-lg border border-border-default bg-card px-3 text-sm text-text-muted focus-within:border-brand/50 focus-within:ring-2 focus-within:ring-brand/20">
          <span className="shrink-0 text-xs font-semibold">種別</span>
          <select
            className="min-w-0 flex-1 bg-transparent text-sm font-semibold text-text-primary outline-none"
            onChange={(event) => setType(event.target.value as DocumentType | "")}
            value={type}
          >
            {DOCUMENT_TYPE_OPTIONS.map((option) => (
              <option key={option.value || "all"} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex h-11 items-center gap-2 rounded-lg border border-border-default bg-card px-3 text-sm text-text-muted focus-within:border-brand/50 focus-within:ring-2 focus-within:ring-brand/20">
          <span className="shrink-0 text-xs font-semibold">表示</span>
          <select
            className="min-w-0 flex-1 bg-transparent text-sm font-semibold text-text-primary outline-none"
            onChange={(event) => setClosedFilter(event.target.value as "exclude" | "only" | "include")}
            value={closedFilter}
          >
            <option value="exclude">通常のドキュメント</option>
            <option value="only">アーカイブ済み</option>
            <option value="include">すべてのドキュメント</option>
          </select>
        </label>
      </section>

      {error && (
        <div className="mt-4 rounded-lg border border-status-failed/30 bg-status-failed/10 p-4 text-sm text-status-failed">
          {error}
        </div>
      )}

      {!loading && refreshFailed && (
        <div role="alert" className="mt-4 flex flex-wrap items-center gap-3 rounded-lg border border-status-failed/30 bg-status-failed/10 p-4 text-sm text-status-failed">
          <p>一覧を更新できませんでした。更新前の内容を表示しています。</p>
          <button type="button" className="action-secondary" onClick={() => setAttempt((value) => value + 1)}><RetryLabel /></button>
        </div>
      )}

      <section className="mt-6">
        {loading ? (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {[0, 1, 2, 3, 4, 5, 6, 7].map((item) => (
              <div className="h-52 animate-pulse rounded-lg border border-border-default bg-card" key={item} />
            ))}
          </div>
        ) : error ? null : documents.length === 0 ? (
          <EmptyDocuments embedded={embedded} projectId={projectId} shelfOnly={closedFilter === "only"} />
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {documents.map((document) => (
              <DocumentArticleCard document={document} projectId={projectId} key={document.id} />
            ))}
          </div>
        )}
      </section>
      {!loading && !error && nextCursor && (
        <div className="mt-4">
          {moreError && <p role="alert" className="mb-2 text-sm text-status-failed">{moreError}</p>}
          <button aria-busy={loadingMore} type="button" disabled={loadingMore} onClick={() => void loadMore()} className="action-secondary">
            <ActionLabel busy={loadingMore} pendingText="読み込み中…">さらに読み込む</ActionLabel>
          </button>
        </div>
      )}
    </div>
  )
}

function EmptyDocuments({ embedded = false, projectId = "", shelfOnly = false }: { embedded?: boolean; projectId?: string; shelfOnly?: boolean }) {
  return (
    <div className="grid place-items-center px-6 py-14 text-center">
      <div className="grid h-12 w-12 place-items-center rounded-lg bg-brand-muted text-brand">
        {shelfOnly ? <Archive className="h-5 w-5" /> : <Sparkles className="h-5 w-5" />}
      </div>
      <h2 className="mt-4 text-base font-semibold text-text-primary">
        {shelfOnly ? "アーカイブしたドキュメントはまだありません" : embedded ? "重要な記事はまだありません" : "ドキュメントはまだありません"}
      </h2>
      <p className="mt-2 max-w-md text-sm leading-6 text-text-muted">
        {embedded
          ? "方針や決定など、このプロジェクトの重要な記事を書くと、ここに並びます。右上の「ドキュメントを作成」から追加できます。"
          : "新しいドキュメントを作成すると、ここから一覧で確認できます。"}
      </p>
      {embedded ? null : (
        <div className="mt-4">
          <DocumentCreateLink projectId={projectId || undefined} />
        </div>
      )}
    </div>
  )
}

function DocumentArticleCard({ document, projectId }: { document: DocumentItem; projectId?: string }) {
  const meta = document.content_format === "sheet" ? { ...DOCUMENT_TYPE_META.draft, label: "スプシ", icon: Table2 } : DOCUMENT_TYPE_META[document.document_type] ?? DOCUMENT_TYPE_META.draft
  const Icon = meta.icon
  const postStatusLabel = document.document_kind === "post"
    ? document.publication_status === "published"
      ? "公開済み投稿"
      : "投稿下書き"
    : null

  return (
    <Link
      className="group flex min-h-52 flex-col overflow-hidden rounded-lg border border-border-default bg-card transition-colors hover:border-brand/35 hover:bg-hover/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
      href={projectId ? `/documents/${document.id}?project_id=${encodeURIComponent(projectId)}` : `/documents/${document.id}`}
    >
      <div className="relative grid min-h-28 flex-1 place-items-center border-b border-border-default bg-primary/70 p-5">
        <div className="absolute inset-0 opacity-40 [background-image:linear-gradient(rgba(255,255,255,0.025)_1px,transparent_1px),linear-gradient(90deg,rgba(255,255,255,0.025)_1px,transparent_1px)] [background-size:24px_24px]" />
        <div className={`relative grid h-12 w-12 place-items-center rounded-lg border ${meta.className}`}>
          <Icon className="h-5 w-5" />
        </div>
        <p className="relative mt-3 line-clamp-2 max-w-full text-center text-xs leading-5 text-text-muted">
          {document.protection_enabled ? <ProtectionBadge /> : document.excerpt || "本文はまだありません"}
        </p>
      </div>

      <div className="min-w-0 p-4">
        <div className="flex min-w-0 items-center gap-2">
          <h2 className="min-w-0 truncate text-sm font-semibold leading-5 text-text-primary group-hover:text-brand">
            {document.title}
            {document.offline_pending && <span className="ml-1 text-xs text-status-pending">送信待ち</span>}
          </h2>
          <span className={`hidden shrink-0 rounded-md border px-1.5 py-0.5 text-[10px] font-semibold sm:inline-flex ${meta.className}`}>
            {meta.label}
          </span>
          {document.slide_url && (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border-default px-1.5 py-0.5 text-[10px] font-semibold text-text-muted">
              <Presentation aria-hidden className="h-3 w-3" />
              スライド
            </span>
          )}
          {postStatusLabel && (
            <span className={`shrink-0 rounded-md border px-1.5 py-0.5 text-[10px] font-semibold ${document.publication_status === "published" ? "border-brand/40 text-brand" : "border-sky-400/30 text-sky-200"}`}>
              {postStatusLabel}
            </span>
          )}
          {document.closed_at && (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border-default px-1.5 py-0.5 text-[10px] font-semibold text-text-muted">
              <Archive aria-hidden className="h-3 w-3" />
              アーカイブ
            </span>
          )}
        </div>

        <div className="mt-3 flex min-w-0 items-center justify-between gap-3 text-xs leading-5 text-text-muted">
          <span className="inline-flex min-w-0 items-center gap-1.5">
            <BookOpen className="h-3.5 w-3.5" />
            <span className="truncate">
              {document.source_task ? document.source_task.title : "自分で作成"}
            </span>
          </span>
          <span className="inline-flex shrink-0 items-center gap-1.5">
            <Clock className="h-3.5 w-3.5" />
            <time>{formatDocumentTime(document.generated_at)}</time>
          </span>
        </div>
        <ArrowRight className="mt-3 h-4 w-4 text-text-muted transition-transform group-hover:translate-x-1 group-hover:text-brand" />
      </div>
    </Link>
  )
}
