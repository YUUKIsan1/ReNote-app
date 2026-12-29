import { apiFetch, apiFetchForOwner } from "@/lib/api/client"
import type { DocumentKind } from "@/types/document"

export type Prompt = { title: string; prompt: string }
export type TemplateContent = {
  title: string
  description: string
  category: string | null
  tags: string[]
  snapshot: {
    tasks: { title: string; description: string }[]
    documents: { title: string; body: string; document_type: string }[]
    ai_prompts: Prompt[]
  }
}
export type PublicTemplate = TemplateContent & {
  author: { display_name: string; username: string }
  clone_count: number
}
export type GalleryTemplate = Omit<PublicTemplate, "snapshot"> & { public_slug: string; published_at: string }
export type GallerySort = "newest" | "popular"
export type GalleryPage = { templates: GalleryTemplate[]; next_cursor: string | null }

export function fetchTemplateGallery(sort: GallerySort, query: string, cursor: string | null, signal: AbortSignal) {
  const params = new URLSearchParams({ sort })
  if (query) params.set("q", query)
  if (cursor) params.set("cursor", cursor)
  return apiFetch<GalleryPage>(`/api/v1/template-gallery?${params}`, { cache: "no-store", signal })
}

export type TemplatePreview = Omit<PublicTemplate, "clone_count"> & { version: string; is_listed: boolean }
export type ManagedTemplate = TemplateContent & {
  public_slug: string
  is_published: boolean
  is_listed: boolean
  clone_count: number
}
export type TemplateSummary = Pick<ManagedTemplate, "title" | "public_slug" | "is_published" | "is_listed" | "clone_count">
export type Candidates = {
  tasks: { id: string; title: string; description: string; selected?: boolean }[]
  documents: {
    id: string
    title: string
    document_kind: DocumentKind
    eligible: boolean
    selected_position?: number | null
    ineligible_reason: "protected" | "sheet" | "post" | null
  }[]
  template: ManagedTemplate | null
}
export type Selection = Omit<TemplateContent, "snapshot"> & {
  ai_prompts: Prompt[]
  is_listed: boolean
  task_ids: string[]
  document_ids: string[]
}

export function fetchCandidates(id: string) {
  return apiFetch<Candidates>(`/api/v1/projects/${id}/template`, { cache: "no-store" })
}

export function previewTemplate(id: string, selection: Selection) {
  return apiFetch<TemplatePreview>(`/api/v1/projects/${id}/template/preview`, {
    method: "POST", body: JSON.stringify(selection), cache: "no-store",
  })
}

export function publishTemplate(id: string, selection: Selection, version: string) {
  return apiFetch<ManagedTemplate>(`/api/v1/projects/${id}/template`, {
    method: "PUT", body: JSON.stringify({ ...selection, version, publish: true }), cache: "no-store",
  })
}

export function fetchDetachedTemplates(owner: string, signal: AbortSignal) {
  return apiFetchForOwner<TemplateSummary[]>("/api/v1/project-templates", owner, { cache: "no-store", signal })
}

export function unlistTemplate(id: string) {
  return apiFetch<ManagedTemplate>(`/api/v1/projects/${id}/template`, {
    method: "PATCH", body: JSON.stringify({ is_listed: false }), cache: "no-store",
  })
}

type TemplateTarget = { projectId: string } | { owner: string; slug: string }

export function changeVisibility(target: TemplateTarget, publish: boolean) {
  const body = JSON.stringify({ is_published: publish })
  return "projectId" in target
    ? apiFetch<ManagedTemplate>(`/api/v1/projects/${target.projectId}/template`, { method: "PATCH", body, cache: "no-store" })
    : apiFetchForOwner<ManagedTemplate>(`/api/v1/project-templates/${target.slug}`, target.owner, { method: "PATCH", body, cache: "no-store" })
}

export function deleteTemplate(target: TemplateTarget) {
  return "projectId" in target
    ? apiFetch(`/api/v1/projects/${target.projectId}/template`, { method: "DELETE" })
    : apiFetchForOwner(`/api/v1/project-templates/${target.slug}`, target.owner, { method: "DELETE" })
}

export function cloneTemplate(slug: string, owner: string, key: string) {
  return apiFetchForOwner<{ project_id: string }>(`/api/v1/public/templates/${slug}/clone`, owner, {
    method: "POST", cache: "no-store", referrerPolicy: "no-referrer", headers: { "Idempotency-Key": key },
  })
}
