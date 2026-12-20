import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { isPlacementAllowedAtStage, parseAdRolloutStage } from "./ad-config.ts"

describe("AdSense staged rollout", () => {
  it("fails closed for missing or unknown stages", () => {
    assert.equal(parseAdRolloutStage(undefined), "off")
    assert.equal(parseAdRolloutStage(""), "off")
    assert.equal(parseAdRolloutStage("all"), "off")
  })

  it("starts with post.bottom only", () => {
    assert.equal(isPlacementAllowedAtStage("post.bottom", "post.bottom"), true)
    assert.equal(isPlacementAllowedAtStage("feed.bottom", "post.bottom"), false)
    assert.equal(isPlacementAllowedAtStage("post.mid", "post.bottom"), false)
  })

  it("unlocks later placements cumulatively in the approved order", () => {
    assert.equal(isPlacementAllowedAtStage("post.bottom", "feed.bottom"), true)
    assert.equal(isPlacementAllowedAtStage("feed.bottom", "feed.bottom"), true)
    assert.equal(isPlacementAllowedAtStage("post.mid", "feed.bottom"), false)
    assert.equal(isPlacementAllowedAtStage("post.mid", "post.mid"), true)
  })
})
