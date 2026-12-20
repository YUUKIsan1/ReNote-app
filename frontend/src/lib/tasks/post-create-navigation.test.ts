import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { taskPostCreatePath } from "./post-create-navigation.ts"

describe("taskPostCreatePath", () => {
  it("returns the Project work list with created id", () => {
    assert.equal(
      taskPostCreatePath({ id: "9", project_id: "42" }),
      "/projects/42?created=9",
    )
    assert.equal(
      taskPostCreatePath({ id: "9", project_id: "42" }, { view: "board" }),
      "/projects/42?view=board&created=9",
    )
  })

  it("returns the Task list instead of the public landing page", () => {
    assert.equal(taskPostCreatePath({ id: "9" }), "/tasks?created=9")
    assert.equal(taskPostCreatePath({ id: "9", project_id: null }), "/tasks?created=9")
  })
})
