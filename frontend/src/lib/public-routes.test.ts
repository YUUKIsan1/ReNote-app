import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { isPublicAdSurfacePath, isPublicPolicyPath } from "./public-routes.ts"

describe("public routes", () => {
  it("keeps policy routes public without widening to work surfaces", () => {
    assert.equal(isPublicPolicyPath("/privacy"), true)
    assert.equal(isPublicPolicyPath("/terms"), true)
    assert.equal(isPublicPolicyPath("/contact"), true)
    assert.equal(isPublicPolicyPath("/settings"), false)
    assert.equal(isPublicPolicyPath("/privacy/export"), false)
  })

  it("limits Phase B ad surfaces to the public feed and post detail", () => {
    assert.equal(isPublicAdSurfacePath("/posts"), true)
    assert.equal(isPublicAdSurfacePath("/p/public-slug"), true)
    assert.equal(isPublicAdSurfacePath("/posts/new"), false)
    assert.equal(isPublicAdSurfacePath("/dashboard"), false)
    assert.equal(isPublicAdSurfacePath("/settings"), false)
  })
})
