import assert from "node:assert/strict"
import { test } from "node:test"
import { mobileDestinations } from "../../components/layout/mobile-destinations.ts"

test("ジャーナルを4番目に表示し、カレンダーと同時に選択しない", () => {
  const tabs = mobileDestinations("journal")
  assert.deepEqual(tabs.map(tab => [tab.label, tab.href]), [
    ["ホーム", "/dashboard"], ["プロジェクト", "/projects"], ["カレンダー", "/calendar"],
    ["ジャーナル", "/journal"], ["チャンネル", "/channels"],
  ])
  const active = (path: string) => tabs.filter(tab => tab.isActive(path)).map(tab => tab.href)
  assert.deepEqual(active("/journal"), ["/journal"])
  assert.deepEqual(active("/calendar"), ["/calendar"])
  assert.deepEqual(active("/calendar/events/new"), ["/calendar"])
  assert.deepEqual(active("/posts/manage"), [])
  assert.deepEqual(active("/p/public-post"), [])
})

test("投稿に戻すと公開ページと投稿管理で投稿が、ジャーナルでカレンダーが選択される", () => {
  const tabs = mobileDestinations("posts")
  assert.deepEqual(tabs.map(tab => tab.href), ["/dashboard", "/projects", "/calendar", "/posts", "/channels"])
  assert.equal(tabs[3].label, "投稿")
  for (const path of ["/posts", "/posts/new", "/posts/manage", "/p/public-post", "/u/author"]) {
    assert.deepEqual(tabs.filter(tab => tab.isActive(path)).map(tab => tab.href), ["/posts"])
  }
  assert.deepEqual(tabs.filter(tab => tab.isActive("/journal")).map(tab => tab.href), ["/calendar"])
})
