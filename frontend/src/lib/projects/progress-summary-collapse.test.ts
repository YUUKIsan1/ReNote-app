import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  readProgressSummaryCollapsed,
  writeProgressSummaryCollapsed,
} from "./progress-summary-collapse.ts"

function memoryStorage() {
  const values = new Map<string, string>()
  return {
    getItem(key: string) {
      return values.get(key) ?? null
    },
    setItem(key: string, value: string) {
      values.set(key, value)
    },
  }
}

describe("progress summary collapse", () => {
  it("defaults to open", () => {
    assert.equal(readProgressSummaryCollapsed("proj-1", memoryStorage()), false)
  })

  it("persists the collapsed flag per project", () => {
    const storage = memoryStorage()
    writeProgressSummaryCollapsed("proj-1", true, storage)
    assert.equal(readProgressSummaryCollapsed("proj-1", storage), true)
    assert.equal(readProgressSummaryCollapsed("proj-2", storage), false)
    writeProgressSummaryCollapsed("proj-1", false, storage)
    assert.equal(readProgressSummaryCollapsed("proj-1", storage), false)
  })

  it("fails open when storage is unavailable", () => {
    const storage = {
      getItem() {
        throw new Error("storage unavailable")
      },
      setItem() {
        throw new Error("storage unavailable")
      },
    }

    assert.equal(readProgressSummaryCollapsed("proj-1", storage), false)
    assert.doesNotThrow(() => writeProgressSummaryCollapsed("proj-1", true, storage))
  })
})
