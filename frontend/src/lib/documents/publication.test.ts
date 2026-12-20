import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  prepareDocumentPostDraft,
  publicationValidationError,
} from "./publication.ts"

describe("Document publication", () => {
  it("prepares the same Document as a Post draft", async () => {
    const calls: Array<{ id: string; input: { document_kind?: string } }> = []

    const result = await prepareDocumentPostDraft("document-42", async (id, input) => {
      calls.push({ id, input })
      return { id, document_kind: input.document_kind }
    })

    assert.deepEqual(calls, [
      { id: "document-42", input: { document_kind: "post" } },
    ])
    assert.deepEqual(result, { id: "document-42", document_kind: "post" })
  })

  it("requires the content used by each Post format", () => {
    assert.equal(
      publicationValidationError({ body: "  ", post_format: "article", slide_url: null }),
      "公開する本文を入力してください。",
    )
    assert.equal(
      publicationValidationError({ body: "補足", post_format: "slide", slide_url: "  " }),
      "公開するスライドURLを入力してください。",
    )
    assert.equal(
      publicationValidationError({
        body: "公開本文",
        post_format: "article",
        slide_url: null,
      }),
      null,
    )
  })
})
