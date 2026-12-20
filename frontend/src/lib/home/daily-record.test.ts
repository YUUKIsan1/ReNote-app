import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { buildDailyRecord, countDoneDailyRecords } from "./daily-record.ts"

const journalReminder = { id: "journal", title: "今日のジャーナルを書きましょう", body: "", href: "/journal" }

describe("daily record", () => {
  it("marks every record done when no reminders remain", () => {
    const items = buildDailyRecord([])
    assert.deepEqual(items.map((item) => item.id), ["memo", "journal", "focus"])
    assert.ok(items.every((item) => item.done))
    assert.equal(countDoneDailyRecords(items), 3)
  })

  it("marks a record undone when its reminder is present", () => {
    const items = buildDailyRecord([journalReminder])
    const journal = items.find((item) => item.id === "journal")
    assert.equal(journal?.done, false)
    assert.equal(journal?.hint, "今日のジャーナルを書きましょう")
    assert.equal(countDoneDailyRecords(items), 2)
  })

  it("keeps a fixed order regardless of reminder order", () => {
    const items = buildDailyRecord([
      { id: "focus", title: "Focusを始めましょう", body: "", href: "/me" },
      { id: "memo", title: "今日のメモを残しましょう", body: "", href: "/memos" },
    ])
    assert.deepEqual(items.map((item) => item.done), [false, true, false])
  })
})
