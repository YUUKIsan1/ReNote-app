import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  buildMeActivities,
  currentMonthRange,
  formatActivityWhen,
  formatFocusDuration,
  isTokyoDateInRange,
  journalHeadline,
  sumHeatmapSeconds,
  tokyoDateKey,
  tokyoDateOffset,
  uniqueJournalDays,
} from "./overview.ts"

describe("formatFocusDuration", () => {
  it("formats hours and minutes like the Pencil overview", () => {
    assert.equal(formatFocusDuration(12 * 3600 + 40 * 60), "12h 40m")
    assert.equal(formatFocusDuration(0), "0h")
    assert.equal(formatFocusDuration(7200), "2h")
  })
})

describe("currentMonthRange", () => {
  it("uses the Tokyo calendar month", () => {
    assert.deepEqual(currentMonthRange(new Date("2026-08-22T03:00:00+09:00")), {
      from: "2026-08-01",
      to: "2026-08-31",
    })
  })
})

describe("sumHeatmapSeconds", () => {
  it("sums only the current month", () => {
    const seconds = sumHeatmapSeconds(
      [
        { date: "2026-07-31", seconds: 1000 },
        { date: "2026-08-01", seconds: 600 },
        { date: "2026-08-22", seconds: 400 },
        { date: "2026-09-01", seconds: 900 },
      ],
      "2026-08-01",
      "2026-08-31",
    )
    assert.equal(seconds, 1000)
  })
})

describe("tokyoDateKey", () => {
  it("counts a late JST night as the next Tokyo calendar day", () => {
    assert.equal(tokyoDateKey("2026-08-31T15:30:00.000Z"), "2026-09-01")
    assert.equal(isTokyoDateInRange("2026-08-31T15:30:00.000Z", "2026-08-01", "2026-08-31"), false)
    assert.equal(isTokyoDateInRange("2026-08-31T14:59:00.000Z", "2026-08-01", "2026-08-31"), true)
  })
})

describe("tokyoDateOffset", () => {
  it("walks backward on the Tokyo calendar", () => {
    assert.equal(tokyoDateOffset(-90, new Date("2026-08-22T03:00:00+09:00")), "2026-05-24")
  })
})

describe("activity copy", () => {
  it("uses Pencil headlines for posts and journal", () => {
    assert.equal(journalHeadline("朝の記録"), "記録を残しました")
    assert.equal(journalHeadline("週次レビュー"), "週次レビューを記録しました")
    assert.equal(
      formatActivityWhen("2026-08-22T05:32:00.000Z", new Date("2026-08-22T15:00:00+09:00")),
      "今日 14:32",
    )
  })

  it("prefers recent published posts and journal entries", () => {
    const now = new Date("2026-08-22T15:00:00+09:00")
    const activities = buildMeActivities(
      [
        {
          id: "old-draft",
          title: "下書き",
          document_type: "draft",
          document_kind: "post",
          post_format: "article",
          excerpt: "",
          generated_at: "2026-08-22T01:00:00.000Z",
          publication_status: "draft",
          published_at: null,
          slug: "draft",
          external_source: null,
          external_id: null,
          project: null,
          source_task: null,
        },
        {
          id: "post-1",
          title: "LP構成を公開する",
          document_type: "draft",
          document_kind: "post",
          post_format: "article",
          excerpt: "",
          generated_at: "2026-08-20T01:00:00.000Z",
          publication_status: "published",
          published_at: "2026-08-21T05:32:00.000Z",
          slug: "lp",
          external_source: null,
          external_id: null,
          project: null,
          source_task: null,
        },
      ],
      [
        {
          id: "journal-1",
          entry_date: "2026-08-22",
          mode: "inner",
          title: "週次レビュー",
          body: "",
          created_at: "2026-08-22T05:32:00.000Z",
          updated_at: "2026-08-22T05:32:00.000Z",
        },
        {
          id: "journal-2",
          entry_date: "2026-07-01",
          mode: "focus",
          title: "古い記録",
          body: "",
          created_at: "2026-07-01T01:00:00.000Z",
          updated_at: "2026-07-01T01:00:00.000Z",
        },
      ],
      now,
    )

    assert.equal(activities.length, 3)
    assert.deepEqual(
      activities.map((item) => item.headline),
      ["週次レビューを記録しました", "投稿を公開しました", "記録を残しました"],
    )
    assert.equal(activities[0].href, "/journal?date=2026-08-22")
    assert.equal(activities[1].href, "/p/lp?from=me")
    assert.equal(activities[1].detail, "昨日 14:32 · LP構成を公開する")
  })
})

describe("uniqueJournalDays", () => {
  it("counts distinct Tokyo dates in the month", () => {
    assert.equal(
      uniqueJournalDays(
        [
          { entry_date: "2026-08-22" },
          { entry_date: "2026-08-22" },
          { entry_date: "2026-07-01" },
        ],
        "2026-08-01",
        "2026-08-31",
      ),
      1,
    )
  })
})
