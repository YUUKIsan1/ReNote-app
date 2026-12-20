import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { describe, it } from "node:test"
import {
  RESUME_EMPTY_ACTION_HREF,
  RESUME_EMPTY_ACTION_LABEL,
  RESUME_EMPTY_MESSAGE,
  resumeViewState,
} from "./resume-state.ts"

describe("resumeViewState", () => {
  it("is empty when there are no resume cards", () => {
    assert.equal(resumeViewState({ loading: false, loadError: null, itemCount: 0 }), "empty")
    assert.equal(resumeViewState({ loading: false, loadError: null, itemCount: null }), "empty")
  })

  it("shows the list when there is at least one card", () => {
    assert.equal(resumeViewState({ loading: false, loadError: null, itemCount: 1 }), "list")
  })

  it("prefers error, then loading, over empty", () => {
    assert.equal(resumeViewState({ loading: false, loadError: "x", itemCount: 0 }), "error")
    assert.equal(resumeViewState({ loading: true, loadError: null, itemCount: 0 }), "loading")
    assert.equal(resumeViewState({ loading: true, loadError: "x", itemCount: 3 }), "error")
  })

  it("does not depend on whether お知らせ was dismissed", () => {
    // 入力にお知らせの状態がないことを型と引数で固定する。
    assert.deepEqual(resumeViewState.length, 1)
    const source = readFileSync(new URL("./resume-state.ts", import.meta.url), "utf8")
    assert.doesNotMatch(source, /announcement|dismiss/i)
  })

  it("points the empty state to the existing Project list / create route", () => {
    assert.equal(RESUME_EMPTY_MESSAGE, "まだ続きはありません")
    assert.equal(RESUME_EMPTY_ACTION_LABEL, "プロジェクトをつくる")
    assert.equal(RESUME_EMPTY_ACTION_HREF, "/projects")
  })

  it("ResumeCards renders the empty state instead of nothing", () => {
    const source = readFileSync(new URL("../../components/dashboard/ResumeCards.tsx", import.meta.url), "utf8")
    assert.match(source, /viewState === "empty"/)
    assert.match(source, /\{RESUME_EMPTY_MESSAGE\}/)
    assert.match(source, /href=\{RESUME_EMPTY_ACTION_HREF\}/)
    assert.doesNotMatch(source, /items\.length === 0\) return null/)
  })
})
