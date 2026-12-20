import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { channelListScreen, featuredHomeChannel, homeListChannels } from "./home-view.ts"

describe("channelListScreen", () => {
  it("shows a CTA-free loading screen before channels are known", () => {
    assert.equal(channelListScreen({ loading: true, error: null, channelCount: 0 }), "loading")
  })

  it("shows the empty state only when the list is actually empty", () => {
    assert.equal(channelListScreen({ loading: false, error: null, channelCount: 0 }), "empty")
    assert.equal(channelListScreen({ loading: false, error: null, channelCount: 1 }), "list")
  })

  it("does not treat a fetch error as an empty channel list", () => {
    assert.equal(
      channelListScreen({
        loading: false,
        error: "チャンネルを取得できませんでした",
        channelCount: 0,
      }),
      "error",
    )
  })

  it("keeps the list visible when a later refresh fails", () => {
    assert.equal(
      channelListScreen({
        loading: false,
        error: "チャンネルを取得できませんでした",
        channelCount: 2,
      }),
      "list",
    )
  })
})

describe("featuredHomeChannel", () => {
  it("prefers a pinned owned channel as いま取り組む", () => {
    const featured = featuredHomeChannel([
      { id: 1, current_user_role: "member", pinned: false },
      { id: 2, current_user_role: "owner", pinned: false },
      { id: 3, current_user_role: "owner", pinned: true },
    ])
    assert.equal(featured?.id, 3)
  })

  it("falls back to the first owned channel, then any joined channel", () => {
    assert.equal(
      featuredHomeChannel([
        { id: 1, current_user_role: "member", pinned: false },
        { id: 2, current_user_role: "owner", pinned: false },
      ])?.id,
      2,
    )
    assert.equal(featuredHomeChannel([{ id: 1, current_user_role: "member", pinned: false }])?.id, 1)
    assert.equal(featuredHomeChannel([]), null)
  })

  it("keeps the remaining channels in 参加中", () => {
    const channels = [
      { id: 1, current_user_role: "owner" as const, pinned: true },
      { id: 2, current_user_role: "member" as const, pinned: false },
    ]
    assert.deepEqual(
      homeListChannels(channels, featuredHomeChannel(channels)).map((channel) => channel.id),
      [2],
    )
  })
})
