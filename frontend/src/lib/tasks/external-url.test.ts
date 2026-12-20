import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { isHttpUrl, normalizeExternalUrlInput } from "./external-url.ts"

describe("external-url helpers", () => {
  it("accepts blank and http(s)", () => {
    assert.equal(isHttpUrl(""), true)
    assert.equal(isHttpUrl("https://github.com/a/b"), true)
    assert.equal(isHttpUrl("javascript:alert(1)"), false)
  })

  it("normalizes blank to null", () => {
    assert.equal(normalizeExternalUrlInput("  "), null)
    assert.equal(normalizeExternalUrlInput("https://example.com"), "https://example.com")
  })
})
