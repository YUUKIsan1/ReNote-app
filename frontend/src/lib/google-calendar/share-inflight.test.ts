import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { shareInflight } from "./share-inflight.ts"

describe("shareInflight", () => {
  it("reuses the in-flight promise until it settles", async () => {
    const box = { current: null as Promise<string> | null }
    let starts = 0
    let resolveFirst!: (value: string) => void
    const first = shareInflight(box, () => {
      starts += 1
      return new Promise<string>((resolve) => {
        resolveFirst = resolve
      })
    })
    const second = shareInflight(box, () => {
      starts += 1
      return Promise.resolve("other")
    })
    assert.equal(starts, 1)
    assert.equal(first, second)
    resolveFirst("ok")
    assert.equal(await first, "ok")
    assert.equal(await second, "ok")

    const third = shareInflight(box, () => {
      starts += 1
      return Promise.resolve("next")
    })
    assert.equal(starts, 2)
    assert.equal(await third, "next")
  })
})
