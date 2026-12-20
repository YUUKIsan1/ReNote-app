import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { isUnfilledAdStatus, resolveAdSlotRenderState } from "./ad-slot-state.ts"

const readyInput = {
  adsenseEnabled: true,
  nodeEnv: "production",
  placementConfigured: true,
  runtimeStatus: "ready" as const,
  slotsEnabled: true,
  unavailable: false,
}

describe("ad slot render state", () => {
  it("fails closed when either master flag or placement config is missing", () => {
    assert.equal(resolveAdSlotRenderState({ ...readyInput, slotsEnabled: false }), "hidden")
    assert.equal(resolveAdSlotRenderState({ ...readyInput, adsenseEnabled: false }), "hidden")
    assert.equal(resolveAdSlotRenderState({ ...readyInput, placementConfigured: false }), "hidden")
  })

  it("keeps placeholders development-only", () => {
    assert.equal(
      resolveAdSlotRenderState({ ...readyInput, adsenseEnabled: false, nodeEnv: "development" }),
      "placeholder",
    )
  })

  it("reserves loading space and hides script errors or unavailable units", () => {
    assert.equal(
      resolveAdSlotRenderState({ ...readyInput, runtimeStatus: "loading" }),
      "loading",
    )
    assert.equal(resolveAdSlotRenderState({ ...readyInput, runtimeStatus: "error" }), "hidden")
    assert.equal(resolveAdSlotRenderState({ ...readyInput, unavailable: true }), "hidden")
  })

  it("recognizes AdSense no-fill state without treating unknown values as failures", () => {
    assert.equal(isUnfilledAdStatus("unfilled"), true)
    assert.equal(isUnfilledAdStatus("filled"), false)
    assert.equal(isUnfilledAdStatus(undefined), false)
  })
})
