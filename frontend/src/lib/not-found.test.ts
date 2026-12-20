import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { NOT_FOUND_ESCAPES } from "./not-found.ts"

describe("not-found escape routes", () => {
  it("offers Home and Project list as the only escape routes", () => {
    assert.deepEqual(
      NOT_FOUND_ESCAPES.map((escape) => ({ href: escape.href, label: escape.label })),
      [
        { href: "/", label: "ホームへ" },
        { href: "/projects", label: "プロジェクト一覧へ" },
      ],
    )
  })

  it("keeps Home and Project list hrefs as first-class destinations", () => {
    assert.equal(
      NOT_FOUND_ESCAPES.some((escape) => escape.href === "/" && escape.label === "ホームへ"),
      true,
    )
    assert.equal(
      NOT_FOUND_ESCAPES.some((escape) => escape.href === "/projects" && escape.label === "プロジェクト一覧へ"),
      true,
    )
  })
})
