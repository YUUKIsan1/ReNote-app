import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  clearTaskCreateDraft,
  emptyTaskCreateDraft,
  isTaskCreateDraftDirty,
  readTaskCreateDraft,
  shouldShowTaskCreateDock,
  taskCreateDraftHref,
  writeTaskCreateDraft,
} from "./create-draft.ts"

function memoryStorage() {
  const values = new Map<string, string>()
  return {
    getItem(key: string) {
      return values.get(key) ?? null
    },
    setItem(key: string, value: string) {
      values.set(key, value)
    },
    removeItem(key: string) {
      values.delete(key)
    },
  }
}

describe("task create draft", () => {
  it("is dirty once a title is typed", () => {
    const draft = { ...emptyTaskCreateDraft("42"), title: "週次" }
    assert.equal(isTaskCreateDraftDirty(draft), true)
    assert.equal(isTaskCreateDraftDirty(emptyTaskCreateDraft("42")), false)
  })

  it("round-trips a dirty draft and forgets a blank one", () => {
    const storage = memoryStorage()
    const draft = { ...emptyTaskCreateDraft("42"), title: "週次" }
    writeTaskCreateDraft(draft, storage)
    assert.equal(readTaskCreateDraft(storage)?.title, "週次")
    writeTaskCreateDraft(emptyTaskCreateDraft("42"), storage)
    assert.equal(readTaskCreateDraft(storage), null)
    clearTaskCreateDraft(storage)
    assert.equal(readTaskCreateDraft(storage), null)
  })

  it("returns to the project create screen and hides the dock there", () => {
    const draft = { ...emptyTaskCreateDraft("42"), title: "週次" }
    assert.equal(taskCreateDraftHref(draft), "/projects/42/new?view=inbox")
    assert.equal(shouldShowTaskCreateDock("/projects/42?view=overview", draft), true)
    assert.equal(shouldShowTaskCreateDock("/projects/42/new", draft), false)
    assert.equal(shouldShowTaskCreateDock("/documents", draft), true)
  })

  it("moves legacy objective and expected output into the unified memo", () => {
    const storage = memoryStorage()
    storage.setItem(
      "renote.task.create-draft",
      JSON.stringify({
        projectId: "42",
        title: "週次",
        sourceMemoText: "背景",
        objective: "意思決定する",
        expectedOutput: "判断メモ",
        endAt: "2026-09-25T11:00",
      }),
    )

    const draft = readTaskCreateDraft(storage)
    assert.equal(draft?.sourceMemoText, "背景\n\n目的: 意思決定する\n\n期待する結果: 判断メモ\n\n終了予定: 2026-09-25T11:00")
    assert.equal("objective" in (draft ?? {}), false)
    assert.equal("expectedOutput" in (draft ?? {}), false)
    assert.equal("endAt" in (draft ?? {}), false)
  })
})

it("restores subtask-only drafts and safely reads old or malformed checklist", () => {
  const storage = memoryStorage()
  const draft = { ...emptyTaskCreateDraft("42"), checklist: ["確認する"] }
  writeTaskCreateDraft(draft, storage)
  assert.deepEqual(readTaskCreateDraft(storage)?.checklist, ["確認する"])
  storage.setItem("renote.task.create-draft", JSON.stringify({ projectId: "42", title: "旧draft" }))
  assert.deepEqual(readTaskCreateDraft(storage)?.checklist, [])
  storage.setItem("renote.task.create-draft", JSON.stringify({ projectId: "42", title: "draft", checklist: [null, {}, "x".repeat(150)] }))
  assert.deepEqual(readTaskCreateDraft(storage)?.checklist, ["x".repeat(120)])
})
