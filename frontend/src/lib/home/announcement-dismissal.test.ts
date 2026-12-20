import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  dismissOperatorAnnouncement,
  readDismissedOperatorAnnouncement,
  visibleOperatorAnnouncement,
} from "./announcement-dismissal.ts"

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

describe("operator announcement dismissal", () => {
  it("persists the dismissed announcement id", () => {
    const storage = memoryStorage()

    dismissOperatorAnnouncement("update-1", storage)

    assert.equal(readDismissedOperatorAnnouncement(storage), "update-1")
  })

  it("treats an empty stored value as not dismissed", () => {
    const storage = memoryStorage()
    storage.setItem("renote.home.dismissed-operator-announcement", "")

    assert.equal(readDismissedOperatorAnnouncement(storage), null)
  })

  it("fails open when browser storage is unavailable", () => {
    const storage = {
      getItem() {
        throw new Error("storage unavailable")
      },
      setItem() {
        throw new Error("storage unavailable")
      },
    }

    assert.equal(readDismissedOperatorAnnouncement(storage), null)
    assert.doesNotThrow(() => dismissOperatorAnnouncement("update-1", storage))
  })

  it("hides the announcement until dismissal state is known", () => {
    const announcement = { id: "update-1" }

    assert.equal(visibleOperatorAnnouncement(announcement, undefined), null)
    assert.equal(visibleOperatorAnnouncement(announcement, "update-1"), null)
    assert.deepEqual(visibleOperatorAnnouncement(announcement, null), announcement)
    assert.deepEqual(visibleOperatorAnnouncement(announcement, "older"), announcement)
  })
})
