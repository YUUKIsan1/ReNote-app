import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { TimeoutError, withTimeout } from "./with-timeout.ts"

describe("withTimeout", () => {
  it("resolves with the inner value when it settles in time", async () => {
    const result = await withTimeout(Promise.resolve("ok"), 50)
    assert.equal(result, "ok")
  })

  it("propagates the inner rejection", async () => {
    await assert.rejects(
      withTimeout(Promise.reject(new Error("boom")), 50),
      (error: unknown) => error instanceof Error && error.message === "boom",
    )
  })

  it("rejects with TimeoutError when the promise never settles", async () => {
    const pending = new Promise<string>(() => {})
    await assert.rejects(withTimeout(pending, 10), TimeoutError)
  })

  it("rejects with TimeoutError when the promise settles after the deadline", async () => {
    const slow = new Promise<string>((resolve) => setTimeout(() => resolve("late"), 100))
    await assert.rejects(withTimeout(slow, 10), TimeoutError)
  })
})
