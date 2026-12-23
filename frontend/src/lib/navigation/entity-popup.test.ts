import assert from "node:assert/strict"
import test from "node:test"
import { closePopupHref, documentIdFromUrl, openPopupHref, taskIdFromUrl } from "./entity-popup.ts"

const origin = "https://app.example"
const id = (path: string) => documentIdFromUrl(new URL(path, origin), origin)

test("only Document detail links open the popup; create, import and edit keep their pages", () => {
  assert.equal(id("/documents/12"), "12")
  assert.equal(id("/documents/12/?project_id=7"), "12")
  for (const path of ["/documents", "/documents/new", "/documents/import", "/documents/12/edit", "/documents/0", "https://other.example/documents/12"]) assert.equal(id(path), null, path)
  assert.equal(taskIdFromUrl(new URL("/tasks/3", origin), origin), "3")
  assert.equal(taskIdFromUrl(new URL("https://other.example/tasks/3"), origin), null)
})

test("one popup at a time, keeping the query of the page underneath", () => {
  const page = `${origin}/projects/7?view=documents&document=1&task=3#top`
  assert.equal(openPopupHref(page, "doc", "2"), "/projects/7?view=documents&document=1&doc=2#top")
  assert.equal(openPopupHref(`${origin}/documents?doc=2`, "task", "3"), "/documents?task=3")
  assert.equal(closePopupHref(page), "/projects/7?view=documents&document=1#top")
})
