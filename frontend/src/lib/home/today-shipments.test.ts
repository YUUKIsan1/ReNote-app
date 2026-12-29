import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { setPostsEnabled } from "../../../test/posts-flag.ts"
import type { DocumentItem } from "../../types/document"
import {
  documentKindLabel,
  filterTodayShipments,
  isShipOnToday,
  shipOnDateKey,
} from "./today-shipments.ts"

function doc(partial: Partial<DocumentItem> & Pick<DocumentItem, "id" | "title">): DocumentItem {
  return {
    document_type: "draft",
    document_kind: "knowledge",
    post_format: "article",
    excerpt: "",
    generated_at: "2026-10-01T00:00:00.000Z",
    external_source: null,
    external_id: null,
    project: null,
    source_task: null,
    ...partial,
  }
}

describe("shipOnDateKey", () => {
  it("keeps YYYY-MM-DD strings", () => {
    assert.equal(shipOnDateKey("2026-10-01"), "2026-10-01")
  })

  it("returns null for blank", () => {
    assert.equal(shipOnDateKey(null), null)
    assert.equal(shipOnDateKey(""), null)
  })
})

describe("isShipOnToday", () => {
  it("matches Tokyo today", () => {
    const now = new Date("2026-09-30T16:00:00.000Z") // 2026-10-01 01:00 JST
    assert.equal(isShipOnToday("2026-10-01", now), true)
    assert.equal(isShipOnToday("2026-09-30", now), false)
  })
})

describe("filterTodayShipments", () => {
  it("returns compact rows for today's ship_on only", t => {
    setPostsEnabled(t, true)
    const now = new Date("2026-10-01T03:00:00+09:00")
    const rows = filterTodayShipments(
      [
        doc({ id: "2", title: "B原稿", ship_on: "2026-10-01", document_kind: "post" }),
        doc({ id: "1", title: "A原稿", ship_on: "2026-10-01" }),
        doc({ id: "3", title: "別日", ship_on: "2026-10-02" }),
        doc({ id: "4", title: "未設定", ship_on: null }),
      ],
      now,
    )

    assert.deepEqual(
      rows.map((row) => [row.id, row.kindLabel, row.href]),
      [
        ["1", "ドキュメント", "/documents/1"],
        ["2", "投稿", "/documents/2"],
      ],
    )
  })

  it("投稿停止中は混在する投稿を今日の件数・一覧に含めない", t => {
    setPostsEnabled(t, false)
    const rows = filterTodayShipments([
      doc({ id: "1", title: "資料", ship_on: "2026-10-01" }),
      doc({ id: "2", title: "原稿", ship_on: "2026-10-01", document_kind: "post" }),
    ], new Date("2026-10-01T03:00:00+09:00"))
    assert.deepEqual(rows.map(row => row.id), ["1"])
  })

  it("returns empty when nothing ships today", () => {
    assert.deepEqual(filterTodayShipments([]), [])
  })
})

describe("documentKindLabel", () => {
  it("labels post and document", () => {
    assert.equal(documentKindLabel("post"), "投稿")
    assert.equal(documentKindLabel("knowledge"), "ドキュメント")
  })
})
