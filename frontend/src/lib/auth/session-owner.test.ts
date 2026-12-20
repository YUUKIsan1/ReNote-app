import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  readPersistedSessionUserId,
  resolveOwnerUserId,
  sessionUserIdFromStoredJson,
} from "./session-owner.ts"

describe("resolveOwnerUserId", () => {
  it("returns the live session subject without touching persisted storage", async () => {
    let persistedReads = 0
    const userId = await resolveOwnerUserId({
      getSessionUserId: async () => "user-live",
      readPersistedUserId: async () => {
        persistedReads += 1
        return "user-persisted"
      },
    })
    assert.equal(userId, "user-live")
    assert.equal(persistedReads, 0)
  })

  it("falls back to the persisted subject when getSession resolves null (expired session, offline refresh)", async () => {
    const userId = await resolveOwnerUserId({
      getSessionUserId: async () => null,
      readPersistedUserId: async () => "user-persisted",
    })
    assert.equal(userId, "user-persisted")
  })

  it("returns null when neither the live session nor the stored one has a subject", async () => {
    const userId = await resolveOwnerUserId({
      getSessionUserId: async () => null,
      readPersistedUserId: async () => null,
    })
    assert.equal(userId, null)
  })
})

describe("sessionUserIdFromStoredJson", () => {
  it("reads the user id from a stored session JSON", () => {
    const raw = JSON.stringify({
      access_token: "token",
      refresh_token: "refresh",
      expires_at: 1,
      user: { id: "user-1" },
    })
    assert.equal(sessionUserIdFromStoredJson(raw), "user-1")
  })

  it("returns null for absent or corrupted storage values", () => {
    assert.equal(sessionUserIdFromStoredJson(null), null)
    assert.equal(sessionUserIdFromStoredJson("not-json"), null)
    assert.equal(sessionUserIdFromStoredJson(JSON.stringify({ user: {} })), null)
    assert.equal(sessionUserIdFromStoredJson(JSON.stringify({})), null)
  })
})

describe("readPersistedSessionUserId", () => {
  it("reads and parses the session through the provided storage", async () => {
    const raw = JSON.stringify({ user: { id: "user-2" } })
    const storage = { getItem: async (key: string) => (key === "sb-x-auth-token" ? raw : null) }
    assert.equal(await readPersistedSessionUserId(storage, "sb-x-auth-token"), "user-2")
  })

  it("returns null when the storage read fails", async () => {
    const storage = {
      getItem: async () => {
        throw new Error("storage unavailable")
      },
    }
    assert.equal(await readPersistedSessionUserId(storage, "k"), null)
  })
})
