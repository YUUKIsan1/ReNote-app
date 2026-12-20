import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { describeRemaining, fitImagesToQuota, IMPORT_QUOTA_FREE, remainingBytes } from "./import-quota.ts"
import type { ImportImage } from "./obsidian-images.ts"

const MiB = 1_048_576
const image = (path: string, size: number): ImportImage => ({ path, bytes: new Uint8Array(size), mime: "image/webp" })

describe("取り込みの上限", () => {
  it("無料枠の暫定値は 本文 5MB・画像 20MB", () => {
    assert.deepEqual(IMPORT_QUOTA_FREE, { markdownBytes: 5 * MiB, imageBytes: 20 * MiB })
  })

  it("残り容量の表示（上限なしは null）", () => {
    assert.equal(remainingBytes({ usedBytes: 6 * MiB, limitBytes: 5 * MiB }), 0)
    assert.equal(remainingBytes({ usedBytes: 1, limitBytes: null }), null)
    assert.equal(describeRemaining("本文", { usedBytes: 0.8 * MiB, limitBytes: 5 * MiB }), "本文 残り 4.2MB / 5.0MB")
    assert.equal(describeRemaining("画像", { usedBytes: 0, limitBytes: 20 * MiB }), "画像 残り 20MB / 20MB")
    assert.equal(describeRemaining("画像", { usedBytes: 0, limitBytes: null }), "画像 上限なし")
    assert.equal(describeRemaining("画像", { usedBytes: null, limitBytes: 20 * MiB }), "画像 使用量を確認できません（上限 20MB）")
    assert.equal(remainingBytes({ usedBytes: null, limitBytes: 20 * MiB }), null)
  })

  it("残り容量に入らない画像は image_quota_exceeded として送らない", () => {
    const result = fitImagesToQuota(
      [image("a.png", 3 * MiB), image("b.png", 2 * MiB), image("c.png", 1 * MiB)],
      { usedBytes: 16 * MiB, limitBytes: 20 * MiB },
    )
    assert.deepEqual(result.images.map((i) => i.path), ["a.png", "c.png"])
    assert.deepEqual(result.skipped, [{ path: "b.png", reason: "image_quota_exceeded" }])
    assert.equal(fitImagesToQuota([image("a.png", 50 * MiB)], { usedBytes: 0, limitBytes: null }).images.length, 1)
    assert.equal(fitImagesToQuota([image("a.png", 50 * MiB)], { usedBytes: null, limitBytes: 20 * MiB }).images.length, 1)
  })
})
