import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { scrollRatio, syncScrollByRatio } from "./scroll-sync.ts"

describe("split preview scroll sync", () => {
  it("maps the source ratio onto the target", () => {
    const source = { scrollTop: 50, scrollHeight: 200, clientHeight: 100 }
    const target = { scrollTop: 0, scrollHeight: 1100, clientHeight: 100 }
    syncScrollByRatio(source, target)
    assert.equal(target.scrollTop, 500)
  })

  it("handles non-scrollable panes and null targets", () => {
    assert.equal(scrollRatio({ scrollTop: 0, scrollHeight: 100, clientHeight: 100 }), 0)
    const target = { scrollTop: 10, scrollHeight: 50, clientHeight: 100 }
    syncScrollByRatio({ scrollTop: 20, scrollHeight: 200, clientHeight: 100 }, target)
    assert.equal(target.scrollTop, 0)
    syncScrollByRatio({ scrollTop: 20, scrollHeight: 200, clientHeight: 100 }, null)
  })
})
