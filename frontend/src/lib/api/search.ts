import { apiFetchForOwner } from "@/lib/api/client"
import { isPostsEnabled } from "@/lib/launch-flags"

export type SearchHit = {
  type: "document" | "memo" | "task" | "event" | "journal" | "project"
  id: string
  title: string
  snippet: string
  protected: boolean
  date?: string
}

type SearchResponse = { results: SearchHit[]; failed_types: SearchHit["type"][] }

export function searchWorkspace(q: string, owner: string, signal: AbortSignal) {
  const params = new URLSearchParams({ q })
  if (!isPostsEnabled()) params.set("document_kind", "knowledge")
  return apiFetchForOwner<SearchResponse>(`/api/v1/search?${params}`, owner, { signal, cache: "no-store" })
}
