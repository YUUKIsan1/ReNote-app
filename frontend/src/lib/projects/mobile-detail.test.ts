import assert from "node:assert/strict"
import { test } from "node:test"
import { nearestProjectDeadline, nextProjectTask, projectReferenceLinks } from "./mobile-detail.ts"

const task = (id: string, status = "pending", scheduled_at: string | null = null) => ({ id, status, scheduled_at })
test("deadline ignores completed and invalid dates, and is absent without an unfinished schedule", () => {
  const now = new Date(2026, 10, 21, 23, 30)
  const due = new Date(2026, 10, 23, 1).toISOString()
  const selected = nearestProjectDeadline([task("1", "approved", now.toISOString()), task("2", "pending", "invalid"), task("3", "pending", due)], now)
  assert.deepEqual(selected, { at: due, label: "あと2日" })
  assert.equal(nearestProjectDeadline([task("1", "approved", due), task("2")], now), null)
  assert.equal(nearestProjectDeadline([task("1", "pending", now.toISOString())], now)?.label, "今日")
  assert.equal(nearestProjectDeadline([task("1", "pending", new Date(2026, 10, 20, 1).toISOString())], now)?.label, "1日超過")
})
test("next task prioritizes started work, then scheduled time, then stable existing order", () => {
  const tasks = [task("1"), task("2", "pending", "2026-11-22"), task("3", "in_progress"), task("4", "revising", "2026-11-23"), task("5", "approved", "2026-11-01")]
  assert.equal(nextProjectTask(tasks)?.id, "4")
  assert.equal(nextProjectTask(tasks.slice(0, 2))?.id, "2")
  assert.equal(nextProjectTask([task("1"), task("2")])?.id, "1")
  assert.equal(nextProjectTask([task("1", "approved")]), null)
  assert.equal(tasks[0].id, "1")
})
test("reference links include only real safe http(s) URLs and collapse duplicates", () => {
  assert.deepEqual(projectReferenceLinks([{ title: "資料", external_url: " https://example.com " }, { title: "重複", external_url: "https://example.com/" }, { title: "危険", external_url: "javascript:alert(1)" }, { title: "認証付き", external_url: "https://user:password@example.com" }, { title: "なし" }]), [{ title: "資料", href: "https://example.com/" }])
  assert.deepEqual(projectReferenceLinks([]), [])
})
