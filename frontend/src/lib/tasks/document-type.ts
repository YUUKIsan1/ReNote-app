import type { DocumentType } from "@/types/document"
import type { DelegationType } from "@/types/task"

const DELEGATION_TO_DOCUMENT_TYPE: Record<DelegationType, DocumentType> = {
  research: "research",
  draft: "draft",
  code: "code",
  review: "review",
  other: "draft",
}

export function documentTypeFromDelegation(delegationType: DelegationType): DocumentType {
  return DELEGATION_TO_DOCUMENT_TYPE[delegationType]
}
