import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { canRequestPublicAd, type AdConsentStatus } from "./request-gate.ts"

const allowed = {
  adsenseEnabled: true,
  consentStatus: "granted" as AdConsentStatus,
  isPublicAdSurface: true,
  placementConfigured: true,
  slotsEnabled: true,
}

describe("public ad request gate", () => {
  it("allows a request only when every boundary is satisfied", () => {
    assert.equal(canRequestPublicAd(allowed), true)
    assert.equal(canRequestPublicAd({ ...allowed, consentStatus: "not-required" }), true)
  })

  it("blocks pending and denied consent before any request", () => {
    assert.equal(canRequestPublicAd({ ...allowed, consentStatus: "pending" }), false)
    assert.equal(canRequestPublicAd({ ...allowed, consentStatus: "denied" }), false)
  })

  it("blocks disabled flags, work surfaces, and missing placement configuration", () => {
    assert.equal(canRequestPublicAd({ ...allowed, slotsEnabled: false }), false)
    assert.equal(canRequestPublicAd({ ...allowed, adsenseEnabled: false }), false)
    assert.equal(canRequestPublicAd({ ...allowed, isPublicAdSurface: false }), false)
    assert.equal(canRequestPublicAd({ ...allowed, placementConfigured: false }), false)
  })
})
