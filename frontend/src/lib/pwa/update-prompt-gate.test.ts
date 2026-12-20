import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { canShowUpdatePrompt, isAppSurfacePath, shouldPresentUpdatePrompt } from "./update-prompt-gate.ts"

const PUBLIC_PATHS = [
  "/", "/login", "/auth/callback", "/oauth/consent", "/rejoin", "/~offline",
  "/privacy", "/terms", "/contact",
  "/posts", "/p/abc123", "/u/someone",
  "/invite/xyz", "/channel-invites/abc", "/project-invites/abc", "/calendar-list-invites/abc",
]
const APP_PATHS = ["/dashboard", "/documents", "/documents/12", "/memos", "/tasks", "/settings", "/posts/new", "/posts/manage", "/channels/1"]

describe("update prompt gate", () => {
  it("hides on LP, auth pages, public Posts and other public surfaces even when signed in", () => {
    for (const path of PUBLIC_PATHS) {
      assert.equal(isAppSurfacePath(path), false, path)
      assert.equal(canShowUpdatePrompt(path, "signed_in"), false, path)
    }
  })

  it("hides for logged-out visitors on any path", () => {
    for (const path of [...PUBLIC_PATHS, ...APP_PATHS]) {
      assert.equal(canShowUpdatePrompt(path, "signed_out"), false, path)
    }
  })

  it("hides while the session is still loading (no flash)", () => {
    for (const path of APP_PATHS) assert.equal(canShowUpdatePrompt(path, "loading"), false, path)
  })

  it("shows on authenticated app screens", () => {
    for (const path of APP_PATHS) assert.equal(canShowUpdatePrompt(path, "signed_in"), true, path)
  })

  it("treats a missing pathname as hidden", () => {
    assert.equal(canShowUpdatePrompt(null, "signed_in"), false)
    assert.equal(canShowUpdatePrompt("", "signed_in"), false)
  })

  it("keeps a public-page request pending until the app is clear of other modals", () => {
    const requested = true
    assert.equal(shouldPresentUpdatePrompt({ requested, allowed: false, blockingModal: false }), false)
    assert.equal(shouldPresentUpdatePrompt({ requested, allowed: true, blockingModal: true }), false)
    assert.equal(shouldPresentUpdatePrompt({ requested, allowed: true, blockingModal: false }), true)
    assert.equal(shouldPresentUpdatePrompt({ requested: false, allowed: true, blockingModal: false }), false)
  })
})
