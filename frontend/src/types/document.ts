import type { DelegationType, TaskStatus } from "@/types/task"

export type DocumentType = "research" | "draft" | "code" | "review"
export type DocumentKind = "knowledge" | "post"
export type PostFormat = "article" | "slide"

export interface DocumentSourceTask {
  id: string
  title: string
  status: TaskStatus
  delegation_type: DelegationType
  approved_at: string | null
}

export interface DocumentProject {
  id: string
  name: string
}

export interface DocumentItem {
  offline_pending?: boolean
  protection_enabled?: boolean
  locked?: boolean
  unlocked_until?: number
  content_format?: "page" | "sheet"
  id: string
  title: string
  document_type: DocumentType
  document_kind: DocumentKind
  post_format: PostFormat
  excerpt: string
  slide_url?: string | null
  generated_at: string
  publication_status?: "draft" | "published"
  published_at?: string | null
  slug?: string | null
  closed_at?: string | null
  ship_on?: string | null
  tags?: string[]
  external_source: string | null
  external_id: string | null
  project: DocumentProject | null
  source_task: DocumentSourceTask | null
}

export interface DocumentDetail extends DocumentItem {
  body: string
  updated_at?: string | null
}

export interface DocumentMarkdownExport {
  markdown: string
  filename: string
}

export interface DocumentFilters {
  q?: string
  type?: DocumentType | ""
  document_kind?: DocumentKind | ""
  project_id?: string
  closed?: "exclude" | "only" | "include"
  ship_on?: string
  limit?: number
  cursor?: string
}

export interface CreateDocumentInput {
  title: string
  document_type: DocumentType
  document_kind?: DocumentKind
  post_format?: PostFormat
  excerpt: string
  slide_url?: string
  project_id?: string
  tags?: string[]
  ship_on?: string | null
}

export interface UpdateDocumentInput {
  expected_updated_at?: string
  title?: string
  document_type?: DocumentType
  document_kind?: DocumentKind
  post_format?: PostFormat
  excerpt?: string
  slide_url?: string
  project_id?: string
  tags?: string[]
  closed?: boolean
  ship_on?: string | null
}
