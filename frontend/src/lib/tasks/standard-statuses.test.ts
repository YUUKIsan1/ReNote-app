import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { STANDARD_STATUSES, TASK_STATUS_LABELS } from "./standard-statuses.ts"

describe("STANDARD_STATUSES ops lanes", () => {
  it("labels Ready / Blocked / Close待ち", () => {
    assert.equal(TASK_STATUS_LABELS.pending, "Ready")
    assert.equal(TASK_STATUS_LABELS.failed, "Blocked")
    assert.equal(TASK_STATUS_LABELS.waiting_approval, "Close待ち")
    assert.deepEqual(STANDARD_STATUSES.map((row) => row.label), [
      "Ready",
      "進行中",
      "Blocked",
      "Close待ち",
      "手直し中",
      "完了",
    ])
  })
})
