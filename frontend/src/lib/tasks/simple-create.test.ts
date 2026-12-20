import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { SIMPLE_TASK_CREATE, simpleTaskCreatePayload } from "./simple-create.ts"

describe("simpleTaskCreatePayload", () => {
  it("uses other as the default type and omits empty schedule and url", () => {
    assert.equal(SIMPLE_TASK_CREATE.delegationType, "other")
    assert.equal(SIMPLE_TASK_CREATE.timeBudgetMinutes, 30)

    const payload = simpleTaskCreatePayload({
      title: "料金表を確認",
      sourceMemoText: "",
      timeBudgetMinutes: 30,
      scheduledAt: "",
      projectId: "42",
      externalUrl: "  ",
    })

    assert.equal(payload.delegation_type, "other")
    assert.equal(payload.project_id, "42")
    assert.equal(payload.scheduled_at, undefined)
    assert.equal(payload.external_url, null)
    assert.equal(payload.objective, "")
    assert.equal(payload.expected_output, "")
  })
})

it("normalizes subtasks to the existing API limits and accepts missing checklist", () => {
  const base = { title: "確認", sourceMemoText: "説明", timeBudgetMinutes: 30, scheduledAt: "", projectId: "42", externalUrl: "" }
  assert.deepEqual(simpleTaskCreatePayload(base).checklist, [])
  assert.deepEqual(simpleTaskCreatePayload({ ...base, checklist: ["  調べる  ", "", "  ", "まとめる"] }).checklist, ["調べる", "まとめる"])
  const items = simpleTaskCreatePayload({ ...base, checklist: Array.from({ length: 25 }, () => "x".repeat(150)) }).checklist
  assert.equal(items.length, 20)
  assert.ok(items.every(item => item.length === 120))
})
