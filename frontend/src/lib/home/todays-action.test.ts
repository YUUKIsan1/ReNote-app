import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { readTodaysActionCollapsed, writeTodaysActionCollapsed } from "./todays-action.ts"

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

describe("todays action collapse", () => {
  it("defaults to open", () => {
    assert.equal(readTodaysActionCollapsed(memoryStorage()), false)
  })

  it("persists the collapsed flag", () => {
    const storage = memoryStorage()
    writeTodaysActionCollapsed(true, storage)
    assert.equal(readTodaysActionCollapsed(storage), true)
    writeTodaysActionCollapsed(false, storage)
    assert.equal(readTodaysActionCollapsed(storage), false)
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

    assert.equal(readTodaysActionCollapsed(storage), false)
    assert.doesNotThrow(() => writeTodaysActionCollapsed(true, storage))
  })
})
