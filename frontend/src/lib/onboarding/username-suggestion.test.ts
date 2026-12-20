import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { suggestedUsername } from "./username-suggestion.ts"

describe("suggestedUsername", () => {
  it("lowercases and strips the display name", () => {
    assert.equal(suggestedUsername("Yuki"), "yuki")
  })

  it("replaces non-username characters with underscores", () => {
    assert.equal(suggestedUsername("Yuki Tanaka!"), "yuki_tanaka")
  })

  it("returns an empty string when nothing usable remains", () => {
    assert.equal(suggestedUsername("優輝"), "")
    assert.equal(suggestedUsername("   "), "")
    assert.equal(suggestedUsername("あいう"), "")
  })

  it("returns an empty string below the minimum length", () => {
    assert.equal(suggestedUsername("ab"), "")
    assert.equal(suggestedUsername("x"), "")
  })

  it("caps the suggestion at 32 characters", () => {
    const long = "abcdefghijklmnopqrstuvwxyzabcdefghijklm"
    assert.equal(suggestedUsername(long).length <= 32, true)
    assert.equal(suggestedUsername(long), long.slice(0, 32))
  })
})
