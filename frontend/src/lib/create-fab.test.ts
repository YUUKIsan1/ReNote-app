import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { describe, it } from "node:test"
import {
  CREATE_FAB_ACTIONS,
  createFabMascotPose,
  createFabMascotSrc,
  shouldShowCreateFab,
  shouldShowBotRequestMascot,
  projectIdForMascot,
} from "./create-fab.ts"

describe("create FAB actions", () => {
  it("keeps tablet Home notice controls clear of the fixed FAB without changing wide desktop padding", () => {
    const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8")
    const notices = read("../components/dashboard/HomeNotices.tsx")
    const card = notices.match(/<div className="([^"]*\bbg-card\b[^"\n]*\bp-4\b[^"]*)"/)
    assert.ok(card, "find the announcement card")
    const classes = new Set(card[1].split(/\s+/))
    for (const expected of ["p-4", "sm:p-5", "md:pr-20", "xl:pr-5"])
      assert.ok(classes.has(expected), `announcement card must keep ${expected}`)
    const fab = read("../components/dashboard/CreateFab.tsx")
    assert.match(fab, /\bmd:right-6\b/, "desktop FAB must stay 24px from the right")
    const trigger = fab.match(/ref=\{triggerRef\}\s+className=(?:"|\{`)([^"`$]+)/)
    assert.ok(trigger, "find the FAB trigger")
    for (const expected of ["h-14", "w-14"])
      assert.ok(trigger[1].split(/\s+/).includes(expected), `FAB size must keep ${expected}`)
  })

  it("offers memo and event creation from the global create menu", () => {
    assert.deepEqual(
      CREATE_FAB_ACTIONS.map((action) => ({ id: action.id, label: action.label, href: action.href })),
      [
        { id: "memo", label: "メモ", href: null },
        { id: "event", label: "予定を作成", href: "/calendar/events/new" },
      ],
    )
  })

  it("uses idle when closed, blink while idle, and wave when the menu is open", () => {
    assert.equal(createFabMascotSrc(createFabMascotPose(false)), "/brand/mascot-idle.webp")
    assert.equal(createFabMascotSrc(createFabMascotPose(false, true)), "/brand/mascot-blink.webp")
    assert.equal(createFabMascotSrc(createFabMascotPose(true, true)), "/brand/mascot-wave.webp")
  })

  it("hides the floating menu during channel focus setup and timing but keeps it on channel details", () => {
    const channel = "/channels/example"
    assert.equal(shouldShowCreateFab(channel), true)
    assert.equal(shouldShowBotRequestMascot(channel), true)
    for (const path of [`${channel}/focus`, `${channel}/focus/`]) {
      assert.equal(shouldShowCreateFab(path), false)
      assert.equal(shouldShowCreateFab(path, "", true), false)
      assert.equal(shouldShowBotRequestMascot(path), false)
    }
  })

  it("stays out of the way on settings and focused create/edit routes", () => {
    assert.equal(shouldShowCreateFab("/settings"), false)
    assert.equal(shouldShowCreateFab("/settings/integrations"), false)
    assert.equal(shouldShowCreateFab("/documents/new"), false)
    assert.equal(shouldShowCreateFab("/documents/42"), false)
    assert.equal(shouldShowCreateFab("/documents/42/edit"), false)
    assert.equal(shouldShowCreateFab("/posts/42/edit"), false)
    assert.equal(shouldShowCreateFab("/projects/42/new"), false)
    assert.equal(shouldShowCreateFab("/projects/42/board"), false)
    assert.equal(shouldShowCreateFab("/calendar/events/new"), false)
    assert.equal(shouldShowCreateFab("/tasks/new"), false)
    assert.equal(shouldShowCreateFab("/tasks/42/edit"), false)
    assert.equal(shouldShowCreateFab("/channels/new"), false)
    assert.equal(shouldShowCreateFab("/channels/example/edit"), false)
    assert.equal(shouldShowCreateFab("/me/settings"), false)
    assert.equal(shouldShowCreateFab("/memos/new"), false)
    assert.equal(shouldShowCreateFab("/projects", "view=create"), false)
    assert.equal(shouldShowCreateFab("/projects/42", "view=board"), false)
    assert.equal(shouldShowCreateFab("/projects/42", "view=overview"), false)
    assert.equal(shouldShowCreateFab("/projects/42"), false)
    assert.equal(shouldShowCreateFab("/projects/42", "view=story"), false)
    assert.equal(shouldShowCreateFab("/projects/42", "", true), true)
    assert.equal(shouldShowCreateFab("/projects/42", "view=story", true), true)
    assert.equal(shouldShowCreateFab("/projects/42", "view=documents", true), true)
    assert.equal(shouldShowCreateFab("/projects/42", "view=board", true), false)
    assert.equal(shouldShowCreateFab("/projects/42", "view=overview", true), false)
    assert.equal(shouldShowCreateFab("/projects/42/new", "", true), false)
    assert.equal(shouldShowCreateFab("/projects", "view=list"), true)
    assert.equal(shouldShowCreateFab("/documents"), true)
  })
})


it("keeps Bot requests reachable on mobile Project and Document working views", () => {
  for (const path of ["/projects/42", "/projects/42/board", "/documents/42", "/tasks/42", "/calendar", "/journal"]) assert.equal(shouldShowBotRequestMascot(path), true, path)
  for (const path of ["/settings/bots", "/projects/42/new", "/tasks/new", "/tasks/42/edit", "/documents/new", "/documents/42/edit"]) assert.equal(shouldShowBotRequestMascot(path), false, path)
  assert.equal(shouldShowBotRequestMascot("/projects", "view=create"), false)
})

it("binds Project memos only on working Project routes", () => {
  for (const path of ["/projects/42", "/projects/42/board", "/projects/42/"]) assert.equal(projectIdForMascot(path), "42")
  for (const path of ["/projects", "/projects/42/new", "/tasks/42", "/calendar"]) assert.equal(projectIdForMascot(path), null)
})


it("reserves mobile Home notice space beside the unchanged FAB and releases it on desktop", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8")
  const tokens = (classes: string) => new Set(classes.replace(/["'\x60]/g, " ").split(/\s+/))
  const notices = read("../components/dashboard/HomeNotices.tsx")
  const sections = [...notices.matchAll(/<section\b[^>]*className="([^"]+)"[^>]*>/g)]
  assert.equal(sections.length, 2, "normal and loading notices must both reserve space")
  for (const [index, section] of sections.entries()) {
    const classes = tokens(section[1])
    for (const expected of ["pr-16", "md:pr-0"])
      assert.ok(classes.has(expected), `notice section ${index} must keep ${expected}`)
  }

  const fab = read("../components/dashboard/CreateFab.tsx")
  const wrapper = fab.match(/className=\{([\s\S]*?)\}>\s*<div className="pointer-events-auto/)
  assert.ok(wrapper, "find the fixed FAB wrapper")
  const placement = tokens(wrapper[1])
  for (const expected of ["fixed", "inset-x-0", "justify-end", "px-4"])
    assert.ok(placement.has(expected), `FAB placement must keep ${expected}; review notice clearance if changed`)
  const trigger = fab.match(/ref=\{triggerRef\}\s+className=(?:"|\{`)([^"`$]+)/)
  assert.ok(trigger, "find the FAB trigger")
  for (const expected of ["h-14", "w-14"])
    assert.ok(tokens(trigger[1]).has(expected), `FAB size must keep ${expected}; review notice clearance if changed`)
})


it("keeps the share capture form clear of floating creation and Bot menus", () => {
  for (const path of ["/share", "/share/"]) {
    assert.equal(shouldShowCreateFab(path), false)
    assert.equal(shouldShowBotRequestMascot(path), false)
  }
})
