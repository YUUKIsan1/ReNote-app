import assert from "node:assert/strict"
import test from "node:test"
import { workViewMenuItems } from "./work-view-menu.ts"

test("project Task views omit calendar unless a calendar href is given", () => {
  assert.deepEqual(
    workViewMenuItems({
      listHref: "/projects/1",
      storyHref: "/projects/1?view=story",
      boardHref: "/projects/1?view=board",
    }).map((item) => item.id),
    ["list", "story", "board"],
  )
})

test("calendar href keeps the calendar destination in the menu", () => {
  assert.equal(
    workViewMenuItems({
      listHref: "/projects/1",
      boardHref: "/projects/1?view=board",
      calendarHref: "/calendar?project_id=1",
    }).at(-1)?.id,
    "calendar",
  )
})
