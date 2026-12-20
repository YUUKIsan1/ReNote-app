import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { createAdConsentStore } from "./consent-store.ts"

describe("ad consent store", () => {
  it("defaults to pending and notifies subscribers when consent changes", () => {
    const store = createAdConsentStore()
    let notifications = 0
    const unsubscribe = store.subscribe(() => {
      notifications += 1
    })

    assert.equal(store.getStatus(), "pending")
    store.setStatus("granted")
    assert.equal(store.getStatus(), "granted")
    assert.equal(notifications, 1)

    store.setStatus("granted")
    assert.equal(notifications, 1)
    unsubscribe()
    store.setStatus("denied")
    assert.equal(notifications, 1)
  })
})
