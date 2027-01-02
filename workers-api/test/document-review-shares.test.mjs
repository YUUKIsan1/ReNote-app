import assert from "node:assert/strict"
import test from "node:test"
import {
  parseReviewComment,
  parseReviewSettings,
  ReviewShareError,
} from "../src/document-review-shares.ts"

test("review comment input trims text and rejects invalid names, bodies and sections", () => {
  assert.deepEqual(
    parseReviewComment({
      section_key: "doc",
      author_name: " Reader ",
      body: " hello\nworld ",
    }),
    {
      section_key: "doc",
      section_excerpt: "",
      author_name: "Reader",
      body: "hello\nworld",
    },
  )
  for (const input of [
    { author_name: "" },
    { author_name: "x".repeat(41) },
    { body: " " },
    { body: "x".repeat(1001) },
    { body: "bad\u0000text" },
    { body: "bad\u0009text" },
    { author_name: "bad\nname" },
    { section_key: "b:abc:0" },
    { section_key: "b:0123456789abcdef:1000" },
    { section_excerpt: "x".repeat(121) },
  ])
    assert.throws(
      () =>
        parseReviewComment({
          section_key: "doc",
          author_name: "Reader",
          body: "hello",
          ...input,
        }),
      (e) => e instanceof ReviewShareError && e.status === 422,
    )
  assert.equal(
    parseReviewComment(
      { section_key: "b:0123456789abcdef:1", body: "😀".repeat(1000) },
      "Account",
    ).author_name,
    "Account",
  )
})

test("review share settings accept only expiry choices and boolean comment controls", () => {
  for (const expires_in of ["7d", "30d", "never"]) {
    assert.equal(
      parseReviewSettings({ expires_in, allow_comments: true }).expires_in,
      expires_in,
    )
  }
  for (const input of [
    { expires_in: ["7d"], allow_comments: true },
    null,
    {},
    { expires_in: "1d", allow_comments: true },
    { expires_in: "7d", allow_comments: "true" },
    { expires_in: "7d", allow_comments: true, reissue: 1 },
  ])
    assert.throws(
      () => parseReviewSettings(input),
      (e) => e.status === 422,
    )
})

test("review account names count Unicode characters and cannot be replaced by guest input", () => {
  const input = { section_key: "doc", body: "Review", author_name: "Guest" }
  for (const n of [40, 41, 80]) {
    assert.equal(
      parseReviewComment(input, "😀".repeat(n)).author_name,
      "😀".repeat(n),
    )
  }
  assert.throws(
    () => parseReviewComment(input, "名".repeat(81)),
    ReviewShareError,
  )
})
