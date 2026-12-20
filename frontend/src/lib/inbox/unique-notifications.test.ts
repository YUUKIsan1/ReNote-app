import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { inboxNotificationsForList, uniqueInboxNotifications } from "./unique-notifications.ts"
import type { Notification } from "../../types/inbox.ts"

function notice(overrides: Partial<Notification> & Pick<Notification, "id">): Notification {
  return {
    kind: "system",
    title: "お知らせ",
    body: "本文",
    created_at: "2026-09-22T01:00:00Z",
    is_read: false,
    ...overrides,
  }
}

describe("inbox notification uniqueness", () => {
  it("drops the same id twice", () => {
    const first = notice({ id: "1", title: "同じ" })
    const unique = uniqueInboxNotifications([first, { ...first }])
    assert.deepEqual(
      unique.map((item) => item.id),
      ["1"],
    )
  })

  it("keeps one journal reminder per day and title", () => {
    const unique = uniqueInboxNotifications([
      notice({
        id: "1",
        kind: "journal_reminder",
        title: "今日の記録を振り返る",
        created_at: "2026-09-22T01:00:00Z",
      }),
      notice({
        id: "2",
        kind: "journal_reminder",
        title: "今日の記録を振り返る",
        created_at: "2026-09-22T12:00:00Z",
      }),
    ])
    assert.deepEqual(
      unique.map((item) => item.id),
      ["1"],
    )
  })

  it("hides home Today's Action kinds from Inbox", () => {
    const listed = inboxNotificationsForList([
      notice({ id: "1", kind: "journal_reminder", title: "今日の記録を振り返る" }),
      notice({ id: "2", kind: "mention", title: "呼ばれました" }),
    ])
    assert.deepEqual(
      listed.map((item) => item.id),
      ["2"],
    )
  })
})
