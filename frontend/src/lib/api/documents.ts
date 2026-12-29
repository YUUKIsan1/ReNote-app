import { isPostsEnabled } from "@/lib/launch-flags"
import { isQueueableSendFailure, QueuedOfflineError } from "@/lib/pwa/outbox"
import { queuePatch } from "@/lib/pwa/offline-views"
import { apiFetch, apiFetchForOwner, readFreshBrowserSessionUserId } from "@/lib/api/client"
import { notifyDocumentsChanged } from "@/lib/documents/events"
import type { DocumentLinkEntry } from "@/lib/markdown/wiki-link-resolver"
import type { ImportItem, ImportSkip } from "@/lib/documents/obsidian-import"
import type {
  CreateDocumentInput,
  DocumentDetail,
  DocumentFilters,
  DocumentItem,
  DocumentMarkdownExport,
  UpdateDocumentInput,
} from "@/types/document"

function documentQuery(filters: DocumentFilters = {}) {
  const params = new URLSearchParams()

  if (filters.q?.trim()) params.set("q", filters.q.trim())
  if (filters.type) params.set("type", filters.type)
  const kind = filters.document_kind ?? (isPostsEnabled() ? undefined : "knowledge")
  if (kind) params.set("document_kind", kind)
  if (filters.project_id) params.set("project_id", filters.project_id)
  if (filters.closed) params.set("closed", filters.closed)
  if (filters.ship_on) params.set("ship_on", filters.ship_on)
  if (filters.limit) params.set("limit", String(filters.limit))
  if (filters.cursor) params.set("cursor", filters.cursor)

  const query = params.toString()
  return query ? `?${query}` : ""
}

export async function fetchDocumentPage(filters: DocumentFilters = {}, expectedUserId?: string): Promise<{ documents: DocumentItem[]; next_cursor?: string | null }> {
  const path = `/api/v1/documents${documentQuery(filters)}`
  return expectedUserId !== undefined
    ? apiFetchForOwner(path, expectedUserId, { cache: "no-store" })
    : apiFetch(path, { cache: "no-store" })
}

export async function fetchDocuments(filters: DocumentFilters = {}): Promise<DocumentItem[]> {
  return (await fetchDocumentPage(filters)).documents
}

export async function fetchDocument(id: string, expectedUserId?: string): Promise<DocumentDetail> {
  const path = `/api/v1/documents/${encodeURIComponent(id)}`
  const data = expectedUserId !== undefined
    ? await apiFetchForOwner<{ document: DocumentDetail }>(path, expectedUserId, { cache: "no-store" })
    : await apiFetch<{ document: DocumentDetail }>(path, { cache: "no-store" })

  return data.document
}

export async function fetchDocumentMarkdown(id: string, expectedUserId?: string): Promise<DocumentMarkdownExport> {
  const path = `/api/v1/documents/${encodeURIComponent(id)}/markdown`
  return expectedUserId !== undefined
    ? apiFetchForOwner<DocumentMarkdownExport>(path, expectedUserId, { cache: "no-store" })
    : apiFetch<DocumentMarkdownExport>(path, { cache: "no-store" })
}

export async function createDocument(input: CreateDocumentInput, expectedUserId?: string): Promise<DocumentDetail> {
  const data = expectedUserId !== undefined
    ? await apiFetchForOwner<{ document: DocumentDetail }>("/api/v1/documents", expectedUserId, { method: "POST", body: JSON.stringify({ document: input }) })
    : await apiFetch<{ document: DocumentDetail }>("/api/v1/documents", { method: "POST", body: JSON.stringify({ document: input }) })

  return data.document
}

export async function updateDocument(id: string, input: UpdateDocumentInput, expectedUserId?: string, allowOffline = false): Promise<DocumentDetail> {
  const path = `/api/v1/documents/${encodeURIComponent(id)}`
  const body = JSON.stringify({ document: input })
  try {
    const data = expectedUserId !== undefined
      ? await apiFetchForOwner<{ document: DocumentDetail }>(path, expectedUserId, { method: "PATCH", body })
      : await apiFetch<{ document: DocumentDetail }>(path, { method: "PATCH", body })
    notifyDocumentsChanged()
    return data.document
  } catch (error) {
    if (!allowOffline || !expectedUserId || !input.expected_updated_at || !isQueueableSendFailure(error)
        || await readFreshBrowserSessionUserId() !== expectedUserId) throw error
    await queuePatch(expectedUserId, { method: "PATCH", body, path, idempotencyKey: crypto.randomUUID() })
    window.dispatchEvent(new Event("renote-outbox-changed"))
    throw new QueuedOfflineError()
  }
}

export async function publishDocument(id: string): Promise<{ document: DocumentDetail; public_url: string }> {
  const result = await apiFetch<{ document: DocumentDetail; public_url: string }>("/api/v1/documents/" + id + "/publish", {
    method: "POST",
  })
  notifyDocumentsChanged()
  return result
}

export async function deleteDocument(id: string): Promise<void> {
  await apiFetch<void>(`/api/v1/documents/${id}`, {
    method: "DELETE",
  })
  notifyDocumentsChanged()
}

/**
 * wiki リンク解決用の本人 Document の索引（本文なし）。
 * 取得開始時のアカウント（expectedUserId）に固定する。途中でアカウントが変わっていたら送らずに失敗する。
 */
export async function fetchDocumentLinkIndex(
  expectedUserId: string,
): Promise<{ documents: DocumentLinkEntry[]; truncated: boolean }> {
  return apiFetchForOwner(`/api/v1/documents/link_index`, expectedUserId, { cache: "no-store" })
}

/**
 * Obsidian の .md を50件まで取り込む（同じパスはスキップ、上書きしない）。
 * ファイルを選んだときのアカウント（expectedUserId）に固定する。途中で切り替わっていたら送らずに失敗する。
 */
export async function importObsidianDocuments(
  expectedUserId: string,
  projectId: string | null,
  documents: ImportItem[],
): Promise<{ created: { path: string; id: string }[]; skipped: ImportSkip[] }> {
  return apiFetchForOwner(`/api/v1/documents/import`, expectedUserId, {
    method: "POST",
    body: JSON.stringify({ project_id: projectId, documents }),
  })
}

/** 取り込みの残り容量（本文・画像の使用量と上限。画像の使用量が読めない環境では null）。上限なしは null。取得時のアカウントに固定する。 */
export async function fetchImportQuota(expectedUserId: string): Promise<{
  markdown: { used_bytes: number; limit_bytes: number | null }
  images: { used_bytes: number | null; limit_bytes: number | null }
}> {
  return apiFetchForOwner(`/api/v1/documents/import/quota`, expectedUserId, { cache: "no-store" })
}

export type RevisionSummary = {
  id: string
  source: "manual" | "bot" | "sync" | "restore"
  created_at: string
  title: string
  excerpt_preview: string
}

export type RevisionComparison = {
  revision: Omit<RevisionSummary, "excerpt_preview"> & { excerpt: string }
  current: { title: string; excerpt: string; updated_at: string }
}

export function fetchDocumentRevisions(id: string, owner: string, signal: AbortSignal) {
  return apiFetchForOwner<{ revisions: RevisionSummary[] }>(
    `/api/v1/documents/${id}/revisions`, owner, { cache: "no-store", signal },
  )
}

export function fetchDocumentRevision(id: string, revisionId: string, owner: string, signal: AbortSignal) {
  return apiFetchForOwner<RevisionComparison>(
    `/api/v1/documents/${id}/revisions/${revisionId}`, owner, { cache: "no-store", signal },
  )
}

export async function restoreDocumentRevision(id: string, revisionId: string, owner: string, updatedAt: string) {
  await apiFetchForOwner<{ document: DocumentDetail }>(
    `/api/v1/documents/${id}/revisions/${revisionId}/restore`, owner,
    { method: "POST", cache: "no-store", body: JSON.stringify({ expected_updated_at: updatedAt }) },
  )
  notifyDocumentsChanged()
}
