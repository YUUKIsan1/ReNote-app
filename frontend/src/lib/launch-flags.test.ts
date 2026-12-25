import assert from "node:assert/strict"
import { describe, it, test } from "node:test"
import {
  isMascotEnabled,
  isPostsEnabled,
  isBotConnectionsEnabled,
  isBotInboxEnabled,
  isBotStyleNoteEnabled,
  isBotRequestAssigneesEnabled,
  isBotRequestOvernightEnabled,
  isBotRequestsUiEnabled,
  isAdSenseEnabled,
  isAdSlotsEnabled,
  isNotionTokenConnectEnabled,
} from "./launch-flags.ts"

describe("launch flags", () => {
  it("shows the mascot only for the exact string true", t => {
    const previous = process.env.NEXT_PUBLIC_MASCOT_ENABLED
    t.after(() => {
      if (previous === undefined) delete process.env.NEXT_PUBLIC_MASCOT_ENABLED
      else process.env.NEXT_PUBLIC_MASCOT_ENABLED = previous
    })
    delete process.env.NEXT_PUBLIC_MASCOT_ENABLED
    assert.equal(isMascotEnabled(), false)
    for (const value of ["", "false", "TRUE", "1", " true", "true "])
      assert.equal(isMascotEnabled(value), false)
    assert.equal(isMascotEnabled("true"), true)
    process.env.NEXT_PUBLIC_MASCOT_ENABLED = "true"
    assert.equal(isMascotEnabled(), true)
  })

  it("shows post entrances only for the exact string true", t => {
    const previous = process.env.NEXT_PUBLIC_POSTS_ENABLED
    t.after(() => {
      if (previous === undefined) delete process.env.NEXT_PUBLIC_POSTS_ENABLED
      else process.env.NEXT_PUBLIC_POSTS_ENABLED = previous
    })
    delete process.env.NEXT_PUBLIC_POSTS_ENABLED
    assert.equal(isPostsEnabled(), false)
    for (const value of ["", "false", "TRUE", "1", " true", "true "])
      assert.equal(isPostsEnabled(value), false)
    assert.equal(isPostsEnabled("true"), true)
    process.env.NEXT_PUBLIC_POSTS_ENABLED = "true"
    assert.equal(isPostsEnabled(), true)
  })

  it("hides Bot request screens unless the exact true value enables them", () => {
    for (const value of [undefined, "", "false", "TRUE", "1"])
      assert.equal(isBotRequestsUiEnabled(value), false)
    assert.equal(isBotRequestsUiEnabled("true"), true)
  })

  it("hides assignee selection unless the exact true value enables it", () => {
    for (const value of [undefined, "", "false", "TRUE", "1"])
      assert.equal(isBotRequestAssigneesEnabled(value), false)
    assert.equal(isBotRequestAssigneesEnabled("true"), true)
  })

  it("hides Bot connections unless the exact true value enables it", () => {
    for (const value of [undefined, "", "false", "TRUE", "1"])
      assert.equal(isBotConnectionsEnabled(value), false)
    assert.equal(isBotConnectionsEnabled("true"), true)
  })
  it("does not expose ad placeholders unless explicitly enabled", () => {
    assert.equal(isAdSlotsEnabled(undefined), false)
    assert.equal(isAdSlotsEnabled("false"), false)
    assert.equal(isAdSlotsEnabled("true"), true)
  })

  it("does not allow AdSense requests unless explicitly enabled", () => {
    assert.equal(isAdSenseEnabled(undefined), false)
    assert.equal(isAdSenseEnabled("false"), false)
    assert.equal(isAdSenseEnabled("TRUE"), false)
    assert.equal(isAdSenseEnabled("true"), true)
  })

  it("keeps token connection in development but hides it in production by default", () => {
    assert.equal(isNotionTokenConnectEnabled("development", undefined), true)
    assert.equal(isNotionTokenConnectEnabled("production", undefined), false)
    assert.equal(isNotionTokenConnectEnabled("production", "true"), true)
  })
})

test("overnight screen flag counts only the exact string true", () => {
  assert.equal(isBotRequestOvernightEnabled("true"), true)
  for (const value of [undefined, "", "false", "TRUE", "1", " true"]) assert.equal(isBotRequestOvernightEnabled(value), false)
})

test("inbox screen flag counts only the exact string true", () => {
  assert.equal(isBotInboxEnabled("true"), true)
  for (const value of [undefined, "", "false", "TRUE", "1", " true"]) assert.equal(isBotInboxEnabled(value), false)
})

test("style note is off unless the exact true value enables it", () => {
  assert.equal(isBotStyleNoteEnabled("true"), true)
  for (const value of [undefined, "", "false", "TRUE", "1", " true"]) assert.equal(isBotStyleNoteEnabled(value), false)
})
