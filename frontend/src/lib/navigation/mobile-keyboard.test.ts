import assert from "node:assert/strict"
import test from "node:test"
import { initialKeyboardState, nextKeyboardState } from "./mobile-keyboard.ts"

const run = (steps: Array<[width: number, height: number, editing: boolean]>) => {
  let state = initialKeyboardState(steps[0][0], steps[0][1])
  return steps.map(([width, height, editing]) => (state = nextKeyboardState(state, { width, height, editing })).open)
}

test("opens when the viewport shrinks while typing and closes when it recovers", () => {
  assert.deepEqual(run([[375, 812, false], [375, 812, true], [375, 476, true], [375, 812, true]]), [false, false, true, false])
})

test("stays open after blur until the keyboard is gone, so the navigation does not jump up", () => {
  assert.deepEqual(run([[375, 812, true], [375, 476, true], [375, 476, false], [375, 812, false]]), [false, true, true, false])
})

test("browser bars, window resizing and rotation are not a keyboard", () => {
  assert.deepEqual(run([[375, 812, true], [375, 740, true]]), [false, false])
  assert.deepEqual(run([[600, 900, false], [600, 500, false], [600, 500, true]]), [false, false, false])
  assert.deepEqual(run([[375, 812, true], [812, 375, true]]), [false, false])
})
