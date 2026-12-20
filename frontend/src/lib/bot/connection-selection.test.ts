import assert from "node:assert/strict"
import test from "node:test"
import { draftConnections, preferredBotChoice, rememberBotChoice } from "./connection-selection.ts"
import type { BotRequestPreview } from "./requests.ts"

test("remembered choices are owner scoped and must still be in the server's draft-capable choices", () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window")
  const storage = new Map<string, string>()
  Object.defineProperty(globalThis, "window", { configurable: true, value: { sessionStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value) },
  } } })
  try {
    const preview = {
      connections: [{ id: "first", can_draft: true }, { id: "second", can_draft: true }, { id: "read-only", can_draft: false }],
      assignees: [{ slot: "muse", connection_id: "second", connection_stale: false }],
    } as BotRequestPreview
    assert.deepEqual(draftConnections(preview).map(c => c.id), ["first", "second"])
    assert.equal(preferredBotChoice("owner-a", preview), "second")
    rememberBotChoice("owner-a", "first")
    assert.equal(preferredBotChoice("owner-a", preview), "first")
    assert.equal(preferredBotChoice("owner-b", preview), "second")
    rememberBotChoice("owner-a", "first", "first")
    assert.equal(preferredBotChoice("owner-a", preview), "second", "a replaced route takes precedence over its remembered predecessor")
    rememberBotChoice("owner-a", "first", "another-route")
    assert.equal(preferredBotChoice("owner-a", preview), "first", "an explicit per-request Bot choice survives another route's reconsent")
    for (const invalid of ["read-only", "revoked", "another-owner-connection"]) {
      rememberBotChoice("owner-a", invalid)
      assert.equal(preferredBotChoice("owner-a", preview), "second")
    }
    preview.assignees![0].connection_stale = true
    assert.equal(preferredBotChoice("owner-a", preview), "first")
    preview.connections = []
    assert.equal(preferredBotChoice("owner-a", preview), "")
    Object.defineProperty(window, "sessionStorage", { get() { throw new Error("blocked") } })
    assert.doesNotThrow(() => rememberBotChoice("owner-a", "first"))
    assert.equal(preferredBotChoice("owner-a", preview), "")
  } finally {
    if (previous) Object.defineProperty(globalThis, "window", previous)
    else Reflect.deleteProperty(globalThis, "window")
  }
})
