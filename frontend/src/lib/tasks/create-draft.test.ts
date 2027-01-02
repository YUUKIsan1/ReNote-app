import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  clearTaskCreateDraft,
  emptyTaskCreateDraft,
  invalidateTaskCreateDrafts,
  isTaskCreateDraftDirty,
  readTaskCreateDraft,
  readTaskDraftSnapshot,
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
    writeTaskCreateDraft(draft, "first", storage)
    assert.equal(readTaskCreateDraft("first", storage)?.title, "週次")
    writeTaskCreateDraft(emptyTaskCreateDraft("42"), "first", storage)
    assert.equal(readTaskCreateDraft("first", storage), null)
    clearTaskCreateDraft("first", storage)
    assert.equal(readTaskCreateDraft("first", storage), null)
  })

  it("only restores or discards a draft for its confirmed owner", () => {
    const storage = memoryStorage()
    const draft = { ...emptyTaskCreateDraft("42"), title: "週次", sourceMemoText: "会議メモ", checklist: ["確認"] }
    writeTaskCreateDraft(draft, "first", storage)
    for (const owner of [null, "", "second"]) {
      assert.equal(readTaskCreateDraft(owner, storage), null)
      clearTaskCreateDraft(owner, storage)
      writeTaskCreateDraft(emptyTaskCreateDraft("42"), owner, storage)
      assert.deepEqual(readTaskCreateDraft("first", storage), draft)
    }
    writeTaskCreateDraft({ ...draft, title: "変更" }, null, storage)
    writeTaskCreateDraft(emptyTaskCreateDraft("99"), "first", storage)
    assert.deepEqual(readTaskCreateDraft("first", storage), draft)
    clearTaskCreateDraft("first", storage)
    assert.equal(readTaskCreateDraft("first", storage), null)
  })

  it("never adopts an unowned draft from a previous version", () => {
    const storage = memoryStorage()
    storage.setItem("renote.task.create-draft", JSON.stringify({ projectId: "42", title: "旧下書き" }))
    assert.equal(readTaskCreateDraft("first", storage), null)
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
        ownerId: "first",
        projectId: "42",
        title: "週次",
        sourceMemoText: "背景",
        objective: "意思決定する",
        expectedOutput: "判断メモ",
        endAt: "2026-09-25T11:00",
      }),
    )

    const draft = readTaskCreateDraft("first", storage)
    assert.equal(draft?.sourceMemoText, "背景\n\n目的: 意思決定する\n\n期待する結果: 判断メモ\n\n終了予定: 2026-09-25T11:00")
    assert.equal("objective" in (draft ?? {}), false)
    assert.equal("expectedOutput" in (draft ?? {}), false)
    assert.equal("endAt" in (draft ?? {}), false)
  })
})

it("restores subtask-only drafts and safely reads old or malformed checklist", () => {
  const storage = memoryStorage()
  const draft = { ...emptyTaskCreateDraft("42"), checklist: ["確認する"] }
  writeTaskCreateDraft(draft, "first", storage)
  assert.deepEqual(readTaskCreateDraft("first", storage)?.checklist, ["確認する"])
  storage.setItem("renote.task.create-draft", JSON.stringify({ ownerId: "first", projectId: "42", title: "旧draft" }))
  assert.deepEqual(readTaskCreateDraft("first", storage)?.checklist, [])
  storage.setItem("renote.task.create-draft", JSON.stringify({ ownerId: "first", projectId: "42", title: "draft", checklist: [null, {}, "x".repeat(150)] }))
  assert.deepEqual(readTaskCreateDraft("first", storage)?.checklist, ["x".repeat(120)])
})

it("cannot resurrect a task draft if shared storage fills up before logout", t => {
  const tab = memoryStorage()
  const shared = memoryStorage()
  const draft = { ...emptyTaskCreateDraft("42"), title: "作業" }
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { sessionStorage: memoryStorage(), localStorage: shared, dispatchEvent() {} },
  })
  t.after(() => Reflect.deleteProperty(globalThis, "window"))
  writeTaskCreateDraft(draft, "first", tab)
  assert.deepEqual(readTaskCreateDraft("first", tab), draft)
  shared.setItem = () => { throw new Error("quota exceeded") }
  invalidateTaskCreateDrafts()
  assert.equal(readTaskCreateDraft("first", tab), null)
  const another = memoryStorage()
  writeTaskCreateDraft(draft, "first", another)
  assert.equal(another.getItem("renote.task.create-draft"), null)
})

it("keeps the version on resume and gives an edited draft its own completion guard", () => {
  const storage = memoryStorage()
  const draft = { ...emptyTaskCreateDraft("42"), title: "確認" }
  const sent = writeTaskCreateDraft(draft, "first", storage)
  const restored = readTaskDraftSnapshot("first", storage)
  assert.ok(sent && restored?.version)
  assert.equal(restored.version.key, sent.key)
  assert.equal(readTaskDraftSnapshot("second", storage), null)
  const edit = writeTaskCreateDraft({ ...draft, sourceMemoText: "追記" }, "first", storage)
  assert.ok(edit)
  assert.notEqual(edit.key, sent.key)
  restored.version.clear()
  assert.equal(readTaskCreateDraft("first", storage)?.sourceMemoText, "追記")
  edit.clear()
  assert.equal(readTaskCreateDraft("first", storage), null)
})
