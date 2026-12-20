import assert from "node:assert/strict"
import { describe, it, test } from "node:test"
import {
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
