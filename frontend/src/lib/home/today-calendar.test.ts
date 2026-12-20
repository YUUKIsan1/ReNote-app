import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { readTodayCalendarCollapsed, writeTodayCalendarCollapsed } from "./today-calendar.ts"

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

describe("today calendar collapse", () => {
  it("defaults to open", () => {
    assert.equal(readTodayCalendarCollapsed(memoryStorage()), false)
  })

  it("persists the collapsed flag", () => {
    const storage = memoryStorage()
    writeTodayCalendarCollapsed(true, storage)
    assert.equal(readTodayCalendarCollapsed(storage), true)
    writeTodayCalendarCollapsed(false, storage)
    assert.equal(readTodayCalendarCollapsed(storage), false)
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

    assert.equal(readTodayCalendarCollapsed(storage), false)
    assert.doesNotThrow(() => writeTodayCalendarCollapsed(true, storage))
  })
})
