import assert from "node:assert/strict"
import test from "node:test"
import { createHistoryGuardEntry, installHistoryGuard, setPopStateGuard } from "./history-guard.ts"

test("only the current editor's history entry is a restore target", () => {
  const routerState = { __NA: true, __PRIVATE_NEXTJS_INTERNALS_TREE: { tree: ["documents"] } }
  const editorA = createHistoryGuardEntry(routerState)
  const editorB = createHistoryGuardEntry(routerState)

  assert.equal(editorB.isCurrentEntry(editorB.state), true)
  assert.equal(editorB.isCurrentEntry(editorA.state), false)
  assert.equal(editorB.isCurrentEntry(routerState), false)
  assert.equal(editorB.isCurrentEntry({ __renoteNavGuard: true }), false)
  assert.equal(editorB.isCurrentEntry(null), false)
  assert.equal(editorB.state.__NA, true)
  assert.equal(editorB.state.__PRIVATE_NEXTJS_INTERNALS_TREE, routerState.__PRIVATE_NEXTJS_INTERNALS_TREE)
})

test("re-entering the same editor does not reuse an old guard identity", () => {
  const oldEntry = createHistoryGuardEntry({ __NA: true })
  const reentered = createHistoryGuardEntry(oldEntry.state)

  assert.equal(reentered.isCurrentEntry(oldEntry.state), false)
  assert.equal(reentered.isCurrentEntry(reentered.state), true)
})

test("guard installed first can block a later router listener", () => {
  const target = new EventTarget()
  installHistoryGuard(target)
  const calls: string[] = []
  target.addEventListener("popstate", () => calls.push("router"))

  setPopStateGuard((event) => {
    calls.push("guard")
    event.stopImmediatePropagation()
  })
  target.dispatchEvent(new Event("popstate"))
  assert.deepEqual(calls, ["guard"])

  calls.length = 0
  setPopStateGuard(() => calls.push("guard-allow"))
  target.dispatchEvent(new Event("popstate"))
  assert.deepEqual(calls, ["guard-allow", "router"])

  calls.length = 0
  setPopStateGuard(null)
  target.dispatchEvent(new Event("popstate"))
  assert.deepEqual(calls, ["router"])
})
