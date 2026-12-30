import assert from "node:assert/strict"
import test from "node:test"
import { historyStateLabel, botRequestDeadlineOptions, canRetryWake, wakeMessage, type BotRequestPreview } from "./requests.ts"

test("a webhook acceptance is not a completed request", () => {
  assert.equal(wakeMessage("accepted").includes("完了ではありません"), true)
  assert.equal(wakeMessage("accepted").includes("作業完了"), false)
  assert.match(wakeMessage("unconfigured"), /保存済みです/)
  assert.equal(wakeMessage("unknown").includes("確認できません"), true)
})

test("a reservation is not a received start", () => {
  for (const code of ["reserved", "unknown"] as const) {
    assert.equal(wakeMessage(code).includes("受け付け済み"), false)
    assert.equal(canRetryWake(code), true)
  }
  assert.match(wakeMessage("reserved"), /処理しています/)
  assert.equal(canRetryWake("accepted"), false)
  assert.equal(canRetryWake("skipped"), false)
})

test("manual connection selection uses its own server window in either direction and preserves legacy guidance", () => {
  const max_due_at = "2026-12-08T01:00:00Z"
  const awake = { id: "awake", client_name: "A", redirect_host: null, can_draft: true, can_status: false, can_wake: true,
    deadline_window: { min_due_at: "2026-12-01T01:00:00Z", recommended_due_at: "2026-12-01T01:10:00Z", max_due_at } }
  const polling = { ...awake, id: "polling", client_name: "B", can_wake: false,
    deadline_window: { min_due_at: "2026-12-01T01:20:00Z", recommended_due_at: "2026-12-01T01:20:00Z", max_due_at } }
  const preview: BotRequestPreview = { version: "1", title_preview: "対象", attachment_bytes: 0, attachment_limit: 16384, status: "pending",
    request_options: { enabled: true, ...awake.deadline_window }, connections: [awake, polling] }
  for (const connections of [[awake, polling], [polling, awake]]) {
    const next = { ...preview, connections }
    for (const selected of [polling, awake]) assert.deepEqual(botRequestDeadlineOptions(next, selected.id), { enabled: true, ...selected.deadline_window })
  }
  assert.deepEqual(botRequestDeadlineOptions(preview, "unknown"), preview.request_options)
  assert.deepEqual(botRequestDeadlineOptions({ ...preview, connections: [{ ...polling, deadline_window: undefined }] }, polling.id), preview.request_options)
  assert.deepEqual(botRequestDeadlineOptions({ ...preview, request_options: { enabled: true, max_due_at }, connections: [{ ...polling, deadline_window: undefined }] }, polling.id), { enabled: true, max_due_at })
  assert.equal(botRequestDeadlineOptions({ ...preview, request_options: undefined }, polling.id), undefined)
  assert.equal(botRequestDeadlineOptions({ ...preview, request_options: { enabled: false, max_due_at } }, polling.id)?.enabled, false)
})

test("the owner sees why a stored instruction is on hold until it is cancelled", () => {
  const request = {state:"pending",reference_needs_edit:true}
  assert.match(historyStateLabel(request), /要修正/)
  assert.equal(historyStateLabel({...request,state:"cancelled"}), "取り消しました")
})
