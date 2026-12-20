import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { channelInvitePath, parseChannelInviteToken } from "./invite.ts"

describe("channel invite tokens", () => {
  const token = "AbCdEfGhIjKlMnOpQrStUvWx"

  it("accepts a copied invite URL", () => {
    assert.equal(
      parseChannelInviteToken(`https://renote.example/channel-invites/${token}?from=share`),
      token,
    )
  })

  it("accepts a bare token and ignores junk", () => {
    assert.equal(parseChannelInviteToken(`  ${token}  `), token)
    assert.equal(parseChannelInviteToken("not-a-token"), null)
    assert.equal(parseChannelInviteToken(""), null)
  })

  it("builds the share path", () => {
    assert.equal(channelInvitePath(token), `/channel-invites/${token}`)
  })
})
