import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { channelVisibility, opensChannelToJoiners } from "./visibility.ts"

describe("channel visibility", () => {
  it("treats a missing value as invite-only", () => {
    assert.equal(channelVisibility(undefined), "invite_only")
    assert.equal(channelVisibility("invite_only"), "invite_only")
    assert.equal(channelVisibility("open"), "open")
  })

  it("asks before an invite-only channel becomes open", () => {
    assert.equal(opensChannelToJoiners("invite_only", "open"), true)
    assert.equal(opensChannelToJoiners("open", "invite_only"), false)
    assert.equal(opensChannelToJoiners("open", "open"), false)
    assert.equal(opensChannelToJoiners("invite_only", "invite_only"), false)
  })
})
