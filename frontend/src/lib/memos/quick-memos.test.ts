import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { filterQuickMemos, formatMemoTimestamp, groupQuickMemos, isStoredQuickMemo, memoDayLabel } from "./quick-memos.ts"

describe("isStoredQuickMemo", () => {
  it("keeps stored notes and drops delegated statuses", () => {
    assert.equal(isStoredQuickMemo({ status: "stored" }), true)
    assert.equal(isStoredQuickMemo({ status: "pending" }), false)
    assert.equal(isStoredQuickMemo({ status: "suggested" }), false)
  })

  it("hides shared notes from the personal pad", () => {
    assert.equal(isStoredQuickMemo({ status: "stored", is_shared: true }), false)
  })
})

describe("filterQuickMemos", () => {
  const memos = [
    { id: "1", status: "stored", memo_text: "今日の気づき" },
    { id: "2", status: "pending", memo_text: "今日の委託" },
    { id: "3", status: "stored", memo_text: "来週のアイデア" },
  ]

  it("returns stored memos only", () => {
    assert.deepEqual(
      filterQuickMemos(memos, "").map((memo) => memo.id),
      ["1", "3"],
    )
  })

  it("searches memo text without using project or channel", () => {
    assert.deepEqual(
      filterQuickMemos(memos, "アイデア").map((memo) => memo.id),
      ["3"],
    )
  })

  it("drops shared stored notes from search results", () => {
    assert.deepEqual(
      filterQuickMemos(
        [
          ...memos,
          { id: "4", status: "stored", memo_text: "共有された気づき", is_shared: true },
        ],
        "気づき",
      ).map((memo) => memo.id),
      ["1"],
    )
  })
})

describe("formatMemoTimestamp", () => {
  it("formats in local time instead of UTC digits", () => {
    assert.equal(formatMemoTimestamp("2026-08-16T09:05:00.000Z"), "8/16 18:05")
  })

  it("keeps the day label and clock on the same local day", () => {
    const now = new Date(2026, 7, 16, 12)
    const iso = "2026-08-15T16:00:00.000Z"
    assert.equal(memoDayLabel(iso, now), "今日")
    assert.equal(formatMemoTimestamp(iso), "8/16 01:00")
  })
})

describe("groupQuickMemos", () => {
  it("groups stored memos into 今日 and 昨日", () => {
    const now = new Date(2026, 7, 16, 12)
    const groups = groupQuickMemos(
      [
        { id: "today", created_at: new Date(2026, 7, 16, 9).toISOString() },
        { id: "yesterday", created_at: new Date(2026, 7, 15, 21).toISOString() },
      ],
      now,
    )

    assert.deepEqual(
      groups.map((group) => [group.label, group.memos.map((memo) => memo.id)]),
      [
        ["今日", ["today"]],
        ["昨日", ["yesterday"]],
      ],
    )
  })
})
