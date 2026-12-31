import assert from "node:assert/strict"
import { test } from "node:test"
import { appendRedoNote, REDO_SHORTCUTS, acceptedBody, inboxArrivalLabel, inboxView, redoBody, reviewErrorMessage, reviewNoteLength, reviewNoteValid, reviewResultMessage, REVIEW_NOTE_MAX_CHARS, type BotInboxItem } from "./inbox.ts"

const item = (id: string, completed_at: string, task: BotInboxItem["task"] = null): BotInboxItem => ({
  id, source_kind: "task", source_id: "1", source_href: "/tasks/1", source_title: "対象", result_href: "/documents/2",
  result_title: "下書き", completed_at, bot_name: "レノ", task,
})

test("arrival labels are JST: 今朝, 今日, 昨日, then month/day", () => {
  const now = Date.parse("2026-12-03T00:30:00Z") // 09:30 JST
  assert.equal(inboxArrivalLabel("2026-12-02T19:12:00Z", now), "今朝 4:12")
  assert.equal(inboxArrivalLabel("2026-12-03T04:05:00Z", Date.parse("2026-12-03T06:00:00Z")), "今日 13:05")
  assert.equal(inboxArrivalLabel("2026-12-02T13:10:00Z", now), "昨日 22:10")
  assert.equal(inboxArrivalLabel("2026-11-30T00:00:00Z", now), "11/30 9:00")
  assert.equal(inboxArrivalLabel("bad", now), "")
})

test("at most five cards, newest first, then ほか n 件 from the server count", () => {
  const items = Array.from({ length: 7 }, (_, i) => item(`r${i}`, new Date(Date.UTC(2026, 11, 2, 15 + i)).toISOString()))
  const view = inboxView(items, 12)
  assert.deepEqual(view.visible.map(i => i.id), ["r6", "r5", "r4", "r3", "r2"])
  assert.equal(view.more, 7)
  const hidden = inboxView(items, 12, new Set(["r6"]))
  assert.equal(hidden.visible[0].id, "r5"); assert.equal(hidden.more, 6)
  assert.deepEqual(inboxView([], 0), { visible: [], more: 0 })
})

test("redo note is 1–500 trimmed code points; bodies match the Worker schema", () => {
  assert.equal(reviewNoteValid("   "), false)
  assert.equal(reviewNoteValid("  短く  "), true)
  assert.equal(reviewNoteLength("𠮷".repeat(REVIEW_NOTE_MAX_CHARS)), 500)
  assert.equal(reviewNoteValid("あ".repeat(501)), false)
  assert.deepEqual(redoBody("  短く ", "op"), { decision: "redo", note: "短く", client_operation_id: "op" })
  assert.deepEqual(acceptedBody(item("a", "2026-12-02T19:00:00Z", { status: "pending", version: "1:v" }), "op"), { decision: "accepted", client_operation_id: "op", expected_task_version: "1:v" })
  const hidden = { ...item("a", "2026-12-02T19:00:00Z", { status: "pending", version: "1:v" }), result_href: null }
  assert.deepEqual(acceptedBody(hidden, "op"), { decision: "accepted", client_operation_id: "op" })
  assert.deepEqual(acceptedBody(item("a", "2026-12-02T19:00:00Z"), "op"), { decision: "accepted", client_operation_id: "op" })
})

test("result and error messages", () => {
  const base = { request_id: "a", replayed: false, reply: null }
  assert.match(reviewResultMessage({ ...base, decision: "accepted", task_update: "approved" }), /承認済み/)
  assert.match(reviewResultMessage({ ...base, decision: "accepted", task_update: "skipped", task_message: "タスクは開いて確認してください" }), /タスクは開いて確認してください/)
  assert.match(reviewResultMessage({ ...base, decision: "redo", task_update: null, reply: { id: "b", request_mode: "overnight", due_at: null } }), /朝までに/)
  assert.match(reviewResultMessage({ ...base, decision: "redo", task_update: null,
    reply: { id: "b", request_mode: "deadline", due_at: null, usage_limited: true } }), /やり直しを依頼しました。今日の上限/)
  assert.match(reviewErrorMessage("reference_ambiguous"), /参照条件/)
  assert.match(reviewErrorMessage("snapshot_too_large"), /短く/)
  assert.match(reviewErrorMessage("review_exists"), /確認済み/)
  assert.match(reviewErrorMessage(undefined), /再試行/)
})

test("redo suggestions preserve prose, avoid duplicates and count the separator and Unicode characters", () => {
  for (const text of REDO_SHORTCUTS) {
    assert.equal(appendRedoNote("", text), text)
    assert.equal(appendRedoNote("手入力、" + text, text), "手入力、" + text)
    assert.equal(appendRedoNote("手入力\n", text), "手入力\n" + text)
    const exact = "📘".repeat(500 - reviewNoteLength(text) - 1)
    assert.equal(appendRedoNote(exact, text), exact + "、" + text)
    assert.equal(appendRedoNote(exact + "字", text), null)
  }
})
