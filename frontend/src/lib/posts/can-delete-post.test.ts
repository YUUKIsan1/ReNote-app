import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { canDeletePublicPost } from "./can-delete-post.ts"

describe("canDeletePublicPost", () => {
  it("allows the author to delete their public post", () => {
    assert.equal(canDeletePublicPost("writer", "writer"), true)
  })

  it("rejects guests and other authors", () => {
    assert.equal(canDeletePublicPost(null, "writer"), false)
    assert.equal(canDeletePublicPost("other", "writer"), false)
    assert.equal(canDeletePublicPost("writer", ""), false)
  })
})
