import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { DOCUMENT_CREATE_LABEL, documentCreateHref, sheetCreateHref } from "./document-create.ts"

describe("document create entry", () => {
  it("uses a single label", () => {
    assert.equal(DOCUMENT_CREATE_LABEL, "ドキュメントを作成")
  })

  it("builds project-scoped and global hrefs", () => {
    assert.equal(documentCreateHref(), "/documents/new")
    assert.equal(documentCreateHref("abc"), "/documents/new?project_id=abc")
    assert.equal(documentCreateHref("a b"), "/documents/new?project_id=a%20b")
  })
})


it("adds a fixed Project return context only for project-scoped creation", () => {
  assert.equal(documentCreateHref("12", true), "/documents/new?project_id=12&return_to=project")
  assert.equal(documentCreateHref(null, true), "/documents/new")
})


it("adds the sheet format without losing Project return context", () => {
  assert.equal(sheetCreateHref(), "/documents/new?format=sheet")
  assert.equal(sheetCreateHref("12", true), "/documents/new?project_id=12&return_to=project&format=sheet")
})

// Include durable-backup contracts in the existing CI entry without workflow edits.
import "./unsaved-draft.test.ts"

it("sheet reference display extracts only strict IDs and never relaxes server origin validation", async () => {
  const { sheetReferenceId } = await import("./sheet-reference.ts")
  const { sheetLinkId } = await import("../../../../shared/document-sheet.ts")
  const alternate = "https://another-frontend.example/documents/2"
  assert.equal(sheetReferenceId(alternate, "document"), "2")
  assert.equal(sheetLinkId(alternate, "document", ["https://app.example"]), null)
  for (const value of ["javascript:alert(1)", "ftp://app.example/documents/2", "https://user:pass@app.example/documents/2", "https://app.example/documents/2#fragment", "https://app.example/documents/2?secret=x", "https://app.example/tasks/2"]) {
    assert.equal(sheetReferenceId(value, "document"), null)
  }
})


it("adds import intent without losing sheet or Project context", () => {
  assert.equal(sheetCreateHref(undefined, false, true), "/documents/new?format=sheet&import=1")
  assert.equal(sheetCreateHref("41", true, true), "/documents/new?project_id=41&return_to=project&format=sheet&import=1")
})
