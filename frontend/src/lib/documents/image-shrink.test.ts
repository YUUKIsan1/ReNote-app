import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { fitWithin, isAnimatedPng, isAnimatedWebp, shrinkImportImage } from "./image-shrink.ts"
import { imageObjectPath, type ImportImage } from "./obsidian-images.ts"

const webp = (size: number) => {
  const bytes = new Uint8Array(Math.max(12, size))
  bytes.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])
  return bytes
}
const png = (size: number): ImportImage => {
  const bytes = new Uint8Array(size)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  return { path: "img/a.png", bytes, mime: "image/png" }
}

describe("画像の縮小", () => {
  it("長辺 1600px に収める（小さいものはそのまま）", () => {
    assert.deepEqual(fitWithin(4000, 3000, 1600), { width: 1600, height: 1200 })
    assert.deepEqual(fitWithin(1000, 5000, 1600), { width: 320, height: 1600 })
    assert.deepEqual(fitWithin(800, 600, 1600), { width: 800, height: 600 })
  })

  it("WebP に変換し、保存名はハッシュのまま拡張子が .webp になる", async () => {
    const out = await shrinkImportImage(png(5000), async () => ({ bytes: webp(1000), resized: true }))
    assert.equal(out.mime, "image/webp")
    assert.equal(out.path, "img/a.png")
    assert.match(await imageObjectPath("u", out), /^u\/obsidian\/[0-9a-f]{64}\.webp$/)
  })

  it("GIF は変換しない（アニメーションを失わない）", async () => {
    const gif: ImportImage = { path: "a.gif", bytes: new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]), mime: "image/gif" }
    let called = false
    const out = await shrinkImportImage(gif, async () => { called = true; return { bytes: webp(1), resized: true } })
    assert.equal(out, gif)
    assert.equal(called, false)
  })

  it("変換に失敗・WebP にならない・縮小なしで大きくなるときは元の画像", async () => {
    const original = png(100)
    assert.equal(await shrinkImportImage(original, async () => { throw new Error("decode") }), original)
    assert.equal(await shrinkImportImage(original, async () => null), original)
    assert.equal(await shrinkImportImage(original, async () => ({ bytes: original.bytes, resized: false })), original)
    assert.equal(await shrinkImportImage(original, async () => ({ bytes: webp(200), resized: false })), original)
    const smaller = await shrinkImportImage(original, async () => ({ bytes: webp(50), resized: false }))
    assert.equal(smaller.mime, "image/webp")
  })

  it("アニメーション WebP・APNG も変換しない", async () => {
    const chunk = (type: string, data: number[]) => {
      const size = data.length
      return [...type].map((c) => c.charCodeAt(0)).concat([size & 255, (size >> 8) & 255, 0, 0], data, size % 2 ? [0] : [])
    }
    const riff = (chunks: number[][]) => new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, ...chunks.flat()])
    const animatedWebp = riff([chunk("VP8X", [0x02, 0, 0, 0, 0, 0, 0, 0, 0, 0]), chunk("ANIM", [0, 0, 0, 0, 0, 0])])
    const flagOnly = riff([chunk("VP8X", [0x02, 0, 0, 0, 0, 0, 0, 0, 0, 0])])
    const stillWebp = riff([chunk("VP8 ", [1, 2, 3, 4])])
    assert.equal(isAnimatedWebp(animatedWebp), true)
    assert.equal(isAnimatedWebp(flagOnly), true)
    assert.equal(isAnimatedWebp(stillWebp), false)

    const pngChunk = (type: string, size = 0) => [0, 0, 0, size, ...[...type].map((c) => c.charCodeAt(0)), ...new Array(size + 4).fill(0)]
    const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
    const apng = new Uint8Array([...sig, ...pngChunk("IHDR", 13), ...pngChunk("acTL", 8), ...pngChunk("IDAT", 2)])
    const png = new Uint8Array([...sig, ...pngChunk("IHDR", 13), ...pngChunk("IDAT", 2), ...pngChunk("acTL", 8)])
    assert.equal(isAnimatedPng(apng), true)
    assert.equal(isAnimatedPng(png), false)

    let called = 0
    const encode = async () => { called += 1; return { bytes: webp(10), resized: true } }
    const keptWebp: ImportImage = { path: "a.webp", bytes: animatedWebp, mime: "image/webp" }
    const keptPng: ImportImage = { path: "a.png", bytes: apng, mime: "image/png" }
    assert.equal(await shrinkImportImage(keptWebp, encode), keptWebp)
    assert.equal(await shrinkImportImage(keptPng, encode), keptPng)
    assert.equal(called, 0)
    assert.equal((await shrinkImportImage({ path: "b.png", bytes: png, mime: "image/png" }, encode)).mime, "image/webp")
  })
})
