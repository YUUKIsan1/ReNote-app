import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  addHomeView,
  catalogViewTypes,
  createHomeView,
  parseHomeViewConfig,
  removeHomeView,
} from "./views.ts"

describe("addHomeView", () => {
  it("creates today only when the first choice is today", () => {
    const views = addHomeView([], "today")

    assert.deepEqual(
      views.map((view) => view.type),
      ["today"],
    )
  })

  it("adds a custom view after ensuring today exists", () => {
    const views = addHomeView([], "focus")

    assert.deepEqual(
      views.map((view) => view.type),
      ["today", "focus"],
    )
  })

  it("does not add a second view of the same type", () => {
    const views = addHomeView(addHomeView([], "focus"), "focus")

    assert.equal(views.filter((view) => view.type === "focus").length, 1)
  })
})

describe("removeHomeView", () => {
  it("keeps today after the last custom view is removed", () => {
    const remaining = removeHomeView(addHomeView([], "focus"), "view-focus")

    assert.deepEqual(
      remaining.map((view) => view.type),
      ["today"],
    )
  })

  it("does not delete today", () => {
    const remaining = removeHomeView(addHomeView([], "today"), "today")

    assert.deepEqual(
      remaining.map((view) => view.type),
      ["today"],
    )
  })
})

describe("catalogViewTypes", () => {
  it("offers 今日を整える only before today exists", () => {
    assert.deepEqual(catalogViewTypes([]), ["today", "focus", "project", "channel", "learn"])
    assert.deepEqual(catalogViewTypes(["today"]), ["focus", "project", "channel", "learn"])
  })
})

describe("parseHomeViewConfig", () => {
  it("returns null for the old modules-shaped v2 payload", () => {
    assert.equal(
      parseHomeViewConfig({
        activeViewId: "normal",
        views: [{ id: "normal", modules: ["tasks"] }],
      }),
      null,
    )
  })

  it("keeps up to 5 chosen task ids", () => {
    const parsed = parseHomeViewConfig({
      activeViewId: "today",
      views: [
        {
          ...createHomeView("today"),
          chosenTaskIds: ["a", "b", "c", "d", "e", "f"],
        },
      ],
    })

    assert.deepEqual(parsed?.views[0]?.chosenTaskIds, ["a", "b", "c", "d", "e"])
  })

  it("clamps todayLimit to 5 and keeps a saved 3", () => {
    const parsed = parseHomeViewConfig({
      activeViewId: "today",
      views: [
        { ...createHomeView("today"), todayLimit: 6 },
        { ...createHomeView("focus"), todayLimit: 3 },
      ],
    })

    assert.equal(parsed?.views.find((view) => view.type === "today")?.todayLimit, 5)
    assert.equal(parsed?.views.find((view) => view.type === "focus")?.todayLimit, 3)
  })

  it("locks each view to its own preview and keeps selectedProjectId", () => {
    const parsed = parseHomeViewConfig({
      activeViewId: "view-project",
      views: [
        {
          ...createHomeView("project"),
          previews: ["project", "today"],
          selectedProjectId: "proj-1",
        },
        createHomeView("today"),
      ],
    })

    assert.ok(parsed)
    const project = parsed.views.find((view) => view.type === "project")
    assert.deepEqual(project?.previews, ["project"])
    assert.equal(project?.selectedProjectId, "proj-1")
    assert.equal(parsed.views[0]?.type, "today")
  })
})
