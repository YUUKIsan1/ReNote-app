import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { sanitizeEventProperties } from "./contract.ts"

describe("sanitizeEventProperties", () => {
  it("rejects events outside the catalog", () => {
    assert.equal(sanitizeEventProperties("not_in_catalog", { project_id: "1" }), null)
  })

  it("keeps allowlisted keys and drops unknown keys", () => {
    assert.deepEqual(
      sanitizeEventProperties("project_revisited", { project_id: "5", title: "secret" }),
      { project_id: "5" },
    )
  })

  it("accepts card_id only in <project_id>:<implemented kind> form", () => {
    assert.deepEqual(
      sanitizeEventProperties("resume_started", { project_id: "7", card_id: "7:in_progress_task" }),
      { project_id: "7", card_id: "7:in_progress_task" },
    )
    assert.deepEqual(sanitizeEventProperties("resume_started", { card_id: "7:blocked_task" }), {})
    assert.deepEqual(sanitizeEventProperties("resume_started", { card_id: "taro.yamada:client-secret" }), {})
  })

  it("accepts enum keys only from the catalogued values", () => {
    assert.deepEqual(sanitizeEventProperties("plan_limit_viewed", { source: "settings" }), { source: "settings" })
    assert.deepEqual(sanitizeEventProperties("plan_limit_viewed", { source: "customer_acme_internal" }), {})
    assert.deepEqual(sanitizeEventProperties("document_saved", { save_kind: "private_diary_entry" }), {})
    assert.deepEqual(sanitizeEventProperties("subscription_started", { plan: "enterprise" }), {})
  })
})
