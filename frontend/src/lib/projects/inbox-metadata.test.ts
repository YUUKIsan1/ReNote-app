import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  projectInboxScreen,
  visibleInboxMetadata,
} from "./inbox-metadata.ts"

describe("project inbox metadata on projectId change", () => {
  it("hides A's header while B is the requested project", () => {
    const visible = visibleInboxMetadata({
      cachedForId: "project-a",
      error: null,
      project: { id: "project-a" },
      requestedProjectId: "project-b",
    })

    assert.equal(projectInboxScreen(visible), "loading")
  })

  it("does not keep A's 404 on screen after moving to B", () => {
    const failedA = visibleInboxMetadata({
      cachedForId: "project-a",
      error: "プロジェクトを読み込めませんでした",
      project: null,
      requestedProjectId: "project-a",
    })
    assert.equal(projectInboxScreen(failedA), "error")

    const movingToB = visibleInboxMetadata({
      cachedForId: "project-a",
      error: "プロジェクトを読み込めませんでした",
      project: null,
      requestedProjectId: "project-b",
    })
    assert.equal(projectInboxScreen(movingToB), "loading")
  })

  it("shows the error screen when B fails after A was visible", () => {
    const failedB = visibleInboxMetadata({
      cachedForId: "project-b",
      error: "プロジェクトを読み込めませんでした",
      project: null,
      requestedProjectId: "project-b",
    })

    assert.equal(projectInboxScreen(failedB), "error")
  })

  it("shows ready metadata only after the matching project is loaded", () => {
    const ready = visibleInboxMetadata({
      cachedForId: "project-b",
      error: null,
      project: { id: "project-b" },
      requestedProjectId: "project-b",
    })

    assert.equal(projectInboxScreen(ready), "ready")
  })
})
