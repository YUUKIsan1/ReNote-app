import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { PROJECT_LOAD_ERROR_ESCAPES, projectLoadErrorMessage } from "./project-error.ts"

describe("project load errors", () => {
  it("does not expose backend details for a missing project", () => {
    const error = {
      status: 404,
      message: "Couldn't find Project with [WHERE projects.user_id = $1]",
    }

    const message = projectLoadErrorMessage(error)

    assert.equal(
      message,
      "プロジェクトが見つかりません。削除済みか、アクセス権がない可能性があります。",
    )
    assert.equal(message.includes("WHERE"), false)
  })

  it("uses a recoverable generic message for unexpected errors", () => {
    assert.equal(
      projectLoadErrorMessage(new Error("private stack detail")),
      "プロジェクトを読み込めませんでした。通信状態を確認して、もう一度お試しください。",
    )
  })

  it("offers Project list and Home as the only escape routes", () => {
    assert.deepEqual(
      PROJECT_LOAD_ERROR_ESCAPES.map((escape) => ({ href: escape.href, label: escape.label })),
      [
        { href: "/projects", label: "プロジェクト一覧へ" },
        { href: "/", label: "ホームへ" },
      ],
    )
  })

  it("keeps Project list and Home hrefs as first-class destinations", () => {
    assert.equal(
      PROJECT_LOAD_ERROR_ESCAPES.some(
        (escape) => escape.href === "/projects" && escape.label === "プロジェクト一覧へ",
      ),
      true,
    )
    assert.equal(
      PROJECT_LOAD_ERROR_ESCAPES.some((escape) => escape.href === "/" && escape.label === "ホームへ"),
      true,
    )
  })
})
