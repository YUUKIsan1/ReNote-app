import assert from "node:assert/strict"
import test from "node:test"
import { getSettingsMenuGroups } from "./menu.ts"

test("Bot settings are hidden until explicitly enabled; other settings remain available", () => {
  const paths = (enabled: boolean) =>
    getSettingsMenuGroups(enabled).flatMap((group) =>
      group.rows.map((row) => row.href),
    )
  assert.equal(paths(false).includes("/settings/bots"), false)
  assert.equal(
    paths(true).filter((path) => path === "/settings/bots").length,
    1,
  )
  assert.deepEqual(
    paths(true).filter((path) => path !== "/settings/bots"),
    paths(false),
  )
  assert.ok(paths(false).includes("/settings/notion"))
  assert.ok(paths(false).includes("/settings/account"))
})
