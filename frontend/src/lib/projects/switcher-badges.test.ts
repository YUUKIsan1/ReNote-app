import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { setPostsEnabled } from "../../../test/posts-flag.ts"
import {
  projectSwitcherBadgeSummary,
  projectSwitcherBadges,
} from "./switcher-badges.ts"

describe("projectSwitcherBadges", () => {
  it("hides zero counts and keeps Ready / Blocked / 公開可 order", t => {
    setPostsEnabled(t, false)
    assert.equal(projectSwitcherBadgeSummary({ ready_task_count: 2, ready_to_publish_count: 3 }), "Ready 2")
    process.env.NEXT_PUBLIC_POSTS_ENABLED = "true"
    assert.deepEqual(
      projectSwitcherBadges({
        ready_task_count: 2,
        blocked_task_count: 0,
        ready_to_publish_count: 3,
      }),
      [
        { key: "ready", label: "Ready", count: 2, tone: "ready" },
        { key: "publishable", label: "公開可", count: 3, tone: "publishable" },
      ],
    )
  })

  it("treats missing counts as zero", () => {
    assert.deepEqual(projectSwitcherBadges({}), [])
    assert.equal(projectSwitcherBadgeSummary({ ready_task_count: 0, blocked_task_count: 1 }), "Blocked 1")
  })
})
