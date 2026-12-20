import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { validAdsTxtRecord } from "./ads-txt.ts"

describe("ads.txt record", () => {
  it("accepts one canonical owner-provided AdSense record", () => {
    assert.equal(
      validAdsTxtRecord(" google.com, pub-1234567890123456, DIRECT, f08c47fec0942fa0 "),
      "google.com, pub-1234567890123456, DIRECT, f08c47fec0942fa0",
    )
  })

  it("rejects missing, placeholder, malformed, and multiline values", () => {
    assert.equal(validAdsTxtRecord(undefined), null)
    assert.equal(validAdsTxtRecord("google.com, pub-PLACEHOLDER, DIRECT, f08c47fec0942fa0"), null)
    assert.equal(validAdsTxtRecord("example.com, pub-123, DIRECT, f08c47fec0942fa0"), null)
    assert.equal(validAdsTxtRecord("google.com, pub-123, DIRECT, f08c47fec0942fa0\ninvalid"), null)
  })
})
