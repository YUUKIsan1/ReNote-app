import type { DocumentDetail, UpdateDocumentInput } from "@/types/document"

type PublicationDocument = Pick<DocumentDetail, "body" | "post_format" | "slide_url">

export function publicationValidationError(document: PublicationDocument): string | null {
  if (document.post_format === "article" && !document.body.trim()) {
    return "公開する本文を入力してください。"
  }
  if (document.post_format === "slide" && !document.slide_url?.trim()) {
    return "公開するスライドURLを入力してください。"
  }
  return null
}

export async function prepareDocumentPostDraft<T>(
  documentId: string,
  update: (id: string, input: UpdateDocumentInput) => Promise<T>,
): Promise<T> {
  return update(documentId, { document_kind: "post" })
}
