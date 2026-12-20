import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { projectCalendarPath, projectDocumentsPath, projectOverviewPath, projectPrimaryTabs } from "./project-view.ts"

describe("projectPrimaryTabs", () => {
  it("places 概要 left of Task and Document without changing Task's default URL", () => {
    assert.deepEqual(projectPrimaryTabs("project-1"), [
      { id: "overview", label: "概要", href: "/projects/project-1?view=overview" },
      { id: "work", label: "タスク", href: "/projects/project-1" },
      { id: "outputs", label: "ドキュメント", href: "/projects/project-1?view=documents" },
    ])
  })

  it("encodes the Project id in the Document tab path", () => {
    assert.equal(
      projectPrimaryTabs("project / 1")[2]?.href,
      "/projects/project%20%2F%201?view=documents",
    )
  })
})

describe("projectOverviewPath", () => {
  it("keeps overview on the Project detail route", () => {
    assert.equal(projectOverviewPath("project-1"), "/projects/project-1?view=overview")
  })
})

describe("projectCalendarPath", () => {
  it("opens Calendar in the Project Task context", () => {
    assert.equal(projectCalendarPath("project / 1"), "/calendar?project_id=project+%2F+1")
  })
})

describe("projectDocumentsPath", () => {
  it("keeps a selected Document inside its Project", () => {
    assert.equal(projectDocumentsPath("41", "36"), "/projects/41?view=documents&document=36")
    assert.equal(projectDocumentsPath("41"), "/projects/41?view=documents")
  })
})
