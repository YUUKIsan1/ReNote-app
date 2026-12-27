import assert from "node:assert/strict"
import test from "node:test"
import { reviewBlocks, groupReviewComments } from "./review-blocks.ts"

test("review blocks split CommonMark and GFM top-level nodes without splitting nested content", () => {
  const markdown =
    "# Heading\n\nParagraph\ncontinued.\n\n- one\n  - nested\n\n> quote\n>\n> paragraph\n\n```js\nconst a = 1\n\nconst b = 2\n```\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n---"
  assert.deepEqual(
    reviewBlocks(markdown).map((b) => b.type),
    [
      "heading",
      "paragraph",
      "list",
      "blockquote",
      "code",
      "table",
      "thematicBreak",
    ],
  )
  for (const block of reviewBlocks(markdown))
    assert.match(block.section_key, /^b:[0-9a-f]{16}:[0-9]{1,3}$/)
})
test("review keys survive preceding insertions and normalized whitespace; duplicates have occurrence keys", () => {
  const original = reviewBlocks("First paragraph.\n\nSame.\n\nSame.")
  const inserted = reviewBlocks(
    "Added.\n\nFirst   paragraph.\n\nSame.\n\nSame.",
  )
  assert.deepEqual(
    inserted.slice(1).map((b) => b.section_key),
    original.map((b) => b.section_key),
  )
  assert.notEqual(original[1].section_key, original[2].section_key)
  assert.ok(original[1].section_key.endsWith(":0"))
  assert.ok(original[2].section_key.endsWith(":1"))
})
test("review comments keep document and changed-position feedback with its original excerpt", () => {
  const blocks = reviewBlocks("Current paragraph.")
  const comments = [
    { section_key: "doc", section_excerpt: "" },
    { section_key: blocks[0].section_key, section_excerpt: "Current" },
    { section_key: "b:0123456789abcdef:0", section_excerpt: "Old paragraph" },
  ]
  const grouped = groupReviewComments(blocks, comments)
  assert.equal(grouped.document.length, 1)
  assert.equal(grouped.blocks.get(blocks[0].section_key)?.length, 1)
  assert.equal(grouped.moved[0].section_excerpt, "Old paragraph")
})
