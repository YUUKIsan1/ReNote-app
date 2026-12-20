import assert from "node:assert/strict"
import { test } from "node:test"
import { botConnectionDisplayCode } from "./connection-labels.ts"

const first = "01234567-0000-4000-8000-000000000001"
const samePrefix = "01234567-1111-4000-8000-000000000001"
const different = "89abcdef-0000-4000-8000-000000000001"

test("connection display codes are short, readable and independent of list order", () => {
  const ids = [first, different]
  assert.equal(botConnectionDisplayCode(first, ids), "0123-4567")
  assert.equal(botConnectionDisplayCode(different, ids), "89AB-CDEF")
  for (const id of ids)
    assert.equal(botConnectionDisplayCode(id, ids), botConnectionDisplayCode(id, [...ids].reverse()))
})

test("connections sharing the short prefix extend only as far as necessary", () => {
  const ids = [first, samePrefix, different]
  assert.equal(botConnectionDisplayCode(first, ids), "0123-4567-0000")
  assert.equal(botConnectionDisplayCode(samePrefix, ids), "0123-4567-1111")
  assert.equal(botConnectionDisplayCode(different, ids), "89AB-CDEF")
})

test("connections differing only at the end remain distinguishable", () => {
  const last = "01234567-0000-4000-8000-000000000002"
  const ids = [first, last]
  assert.notEqual(botConnectionDisplayCode(first, ids), botConnectionDisplayCode(last, ids))
  assert.equal(botConnectionDisplayCode(first, ids), "0123-4567-0000-4000-8000-0000-0000-0001")
})
