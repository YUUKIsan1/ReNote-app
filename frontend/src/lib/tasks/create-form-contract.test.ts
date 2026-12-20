import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { describe, it } from "node:test"

const source = readFileSync(
  new URL("../../components/tasks/NewTaskClient.tsx", import.meta.url),
  "utf8",
)

describe("Task create form contract", () => {
  it("keeps the task sheet to title, description, one date, subtasks and optional details", () => {
    const start = source.indexOf("const cancelHref")
    const projectForm = source.slice(start)

    assert.match(projectForm, /name="title"[\s\S]*?required/)
    assert.equal(projectForm.match(/type="datetime-local"/g)?.length, 1)
    assert.match(projectForm, /htmlFor="project-task-schedule"[\s\S]*?id="project-task-schedule"/)
    assert.match(projectForm, /Drawer.Footer/)
    assert.match(projectForm, /タスクを追加する/)
    assert.match(projectForm, /name="source_memo"/)
    assert.match(projectForm, /name=\{`checklist-\$\{index\}`\}/)
    assert.match(projectForm, /その他（リンク・ラベル）/)
    assert.doesNotMatch(projectForm, />\s*目的\s*</)
    assert.doesNotMatch(projectForm, /期待アウトプット/)
  })

  it("does not ask for internal type or output fields anywhere in Task creation", () => {
    assert.doesNotMatch(source, /作業の型|委託タイプ|期待アウトプット/)
    assert.doesNotMatch(source, /setObjective|setExpectedOutput|setEndAt|isProjectLocked/)
  })
})
