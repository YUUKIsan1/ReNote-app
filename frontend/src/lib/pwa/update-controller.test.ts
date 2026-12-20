import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { UpdatePromptController } from "./update-controller.ts"

describe("UpdatePromptController", () => {
  it("shows on waiting and reloads only after accepting and that worker takes control", () => {
    const c = new UpdatePromptController()
    const swV2 = { scriptURL: "/serwist/sw.js?v2" } as unknown as ServiceWorker

    assert.deepEqual(c.onWaiting(swV2), ["show"])
    assert.deepEqual(c.accept(), ["skip-waiting"])
    assert.deepEqual(c.onControlling(swV2), ["reload"])
  })

  it("does not reload for a controller that was not accepted on this tab", () => {
    const c = new UpdatePromptController()
    const swV2 = {} as ServiceWorker
    const swV3 = {} as ServiceWorker

    // Two-tab scenario: tab B sees the toast, tab A applies v2.
    c.onWaiting(swV2)
    assert.deepEqual(c.onControlling(swV2), ["hide"])
    assert.equal(c.isVisible, false)

    // v3 arrives and is applied by the other tab as well — still no reload.
    c.onWaiting(swV3)
    assert.deepEqual(c.onControlling(swV3), ["hide"])
  })

  it("turns an accept tap into an explicit reload when the waiting worker is already gone", () => {
    const c = new UpdatePromptController()
    const swV2 = {} as ServiceWorker

    c.onWaiting(swV2)
    c.onControlling(swV2) // another tab activated it; toast cleared
    assert.deepEqual(c.accept(), ["hide", "reload"])
  })

  it("clears a stale acceptance when a different generation takes control", () => {
    const c = new UpdatePromptController()
    const swV2 = {} as ServiceWorker
    const swV3 = {} as ServiceWorker

    c.onWaiting(swV2)
    c.accept()
    // v3 takes control without this tab approving it.
    assert.deepEqual(c.onControlling(swV3), ["hide"])
    // A later control change must not reload either — acceptance was dropped.
    assert.deepEqual(c.onControlling(swV3), ["hide"])
  })

  it("hides on dismiss and a new waiting reopens the toast", () => {
    const c = new UpdatePromptController()
    const swV2 = {} as ServiceWorker
    const swV3 = {} as ServiceWorker

    c.onWaiting(swV2)
    assert.deepEqual(c.dismiss(), ["hide"])
    assert.deepEqual(c.onWaiting(swV3), ["show"])
  })
})
