import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { projectHomeScreen } from "./home-view.ts"

describe("projectHomeScreen", () => {
  it("shows the explicit create screen without waiting for the list or its error", () => {
    for (const loading of [true, false]) {
      for (const error of [null, "一覧の取得に失敗しました"]) {
        assert.equal(projectHomeScreen({ loading, error, showCreate: true }), "create")
      }
    }
  })

  it("shows a CTA-free loading screen before projects are known", () => {
    assert.equal(
      projectHomeScreen({ loading: true, error: null, showCreate: false }),
      "loading",
    )
  })

  it("shows the project list on /projects and the form only when view=create", () => {
    assert.equal(
      projectHomeScreen({ loading: false, error: null, showCreate: false }),
      "list",
    )
    assert.equal(
      projectHomeScreen({ loading: false, error: null, showCreate: true }),
      "create",
    )
  })

  it("does not treat a fetch error as an empty project list", () => {
    assert.equal(
      projectHomeScreen({
        loading: false,
        error: "プロジェクトを取得できませんでした",
        showCreate: false,
      }),
      "error",
    )
  })

  it("keeps the project list as the first screen when projects exist", () => {
    assert.equal(
      projectHomeScreen({ loading: false, error: null, showCreate: false }),
      "list",
    )
  })
})
