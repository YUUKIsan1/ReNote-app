import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  adsenseScriptSrc,
  getAdSensePlacementConfig,
  getAdSenseScriptClientId,
  type AdSenseConfigInput,
} from "./ad-config.ts"

const validConfig: AdSenseConfigInput = {
  clientId: "ca-pub-1234567890123456",
  enabledPlacements: "post.bottom,feed.bottom",
  rolloutStage: "feed.bottom",
  slotIds: {
    "feed.bottom": "2222222222",
    "post.bottom": "1111111111",
    "post.mid": "3333333333",
  },
}

describe("AdSense placement config", () => {
  it("returns only explicitly enabled, configured Phase B placements", () => {
    assert.deepEqual(getAdSensePlacementConfig("post.bottom", validConfig), {
      clientId: "ca-pub-1234567890123456",
      format: "rectangle",
      slotId: "1111111111",
    })
    assert.equal(getAdSensePlacementConfig("post.mid", validConfig), null)
    assert.equal(getAdSensePlacementConfig("post.top", validConfig), null)
    assert.equal(getAdSensePlacementConfig("profile.top", validConfig), null)
  })

  it("enforces rollout order even when later placements are allowlisted", () => {
    assert.equal(
      getAdSensePlacementConfig("feed.bottom", {
        ...validConfig,
        rolloutStage: "post.bottom",
      }),
      null,
    )
    assert.equal(
      getAdSensePlacementConfig("post.bottom", {
        ...validConfig,
        rolloutStage: "post.bottom",
      })?.slotId,
      "1111111111",
    )
    assert.equal(getAdSenseScriptClientId({ ...validConfig, rolloutStage: "off" }), null)
  })

  it("fails closed for missing and malformed owner configuration", () => {
    assert.equal(
      getAdSensePlacementConfig("post.bottom", { ...validConfig, clientId: "pub-placeholder" }),
      null,
    )
    assert.equal(
      getAdSensePlacementConfig("post.bottom", {
        ...validConfig,
        slotIds: { ...validConfig.slotIds, "post.bottom": "slot-placeholder" },
      }),
      null,
    )
    assert.equal(
      getAdSensePlacementConfig("post.bottom", { ...validConfig, enabledPlacements: "" }),
      null,
    )
  })

  it("loads the canonical script only when at least one placement is ready", () => {
    assert.equal(getAdSenseScriptClientId(validConfig), "ca-pub-1234567890123456")
    assert.equal(
      adsenseScriptSrc("ca-pub-1234567890123456"),
      "https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-1234567890123456",
    )
    assert.equal(getAdSenseScriptClientId({ ...validConfig, enabledPlacements: "" }), null)
  })
})
