import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { taskDescriptionDraft } from "./description.ts"

describe("taskDescriptionDraft", () => {
  it("prefers saved description over older fallback fields", () => {
    assert.equal(
      taskDescriptionDraft({
        description: "残した詳細",
        objective: "目的",
        source_memo: { id: "1", memo_text: "依頼メモ" },
        source_memo_text: "依頼テキスト",
      }),
      "残した詳細",
    )
  })

  it("falls back to objective then source memo when description is empty", () => {
    assert.equal(
      taskDescriptionDraft({
        description: "  ",
        objective: "判断材料を残す",
        source_memo: null,
        source_memo_text: "依頼",
      }),
      "判断材料を残す",
    )
    assert.equal(
      taskDescriptionDraft({
        description: "",
        objective: "",
        source_memo: { id: null, memo_text: "依頼メモ" },
        source_memo_text: "",
      }),
      "依頼メモ",
    )
  })
})
