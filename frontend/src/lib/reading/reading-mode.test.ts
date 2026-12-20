import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { buildTocEntries, nextChromeHidden, shouldShowToc, tocScrollBehavior } from "./reading-mode.ts"

describe("reading mode chrome", () => {
  it("always shows chrome near the top", () => {
    assert.equal(nextChromeHidden(true, 400, 20), false)
  })
  it("hides on scroll down and shows on scroll up", () => {
    assert.equal(nextChromeHidden(false, 200, 260), true)
    assert.equal(nextChromeHidden(true, 600, 500), false)
  })
  it("ignores small jitter", () => {
    assert.equal(nextChromeHidden(true, 300, 305), true)
    assert.equal(nextChromeHidden(false, 300, 295), false)
  })
})

describe("reading mode toc", () => {
  it("only shows for long documents with enough headings", () => {
    assert.equal(shouldShowToc(3, 1500), true)
    assert.equal(shouldShowToc(2, 5000), false)
    assert.equal(shouldShowToc(5, 800), false)
  })
  it("builds entries with stable ids and levels", () => {
    const entries = buildTocEntries([
      { id: "", tagName: "H1", textContent: " はじめに " },
      { id: "custom", tagName: "H2", textContent: "手順\n詳細" },
      { id: "", tagName: "H3", textContent: "   " },
    ])
    assert.deepEqual(entries, [
      { id: "reading-heading-1", level: 1, text: "はじめに" },
      { id: "custom", level: 2, text: "手順 詳細" },
    ])
  })
})

describe("public post ad placement is unchanged", () => {
  it("keeps top / body(mid) / bottom ads in the same order", async () => {
    const { readFileSync } = await import("node:fs")
    const source = readFileSync(new URL("../../components/profile/PublicPostClient.tsx", import.meta.url), "utf8")
    const top = source.indexOf('placement="post.top"')
    const body = source.indexOf("<PublicPostBody body={post.body} showMidAd={!isSlide} />")
    const bottom = source.indexOf('placement="post.bottom"')
    assert.ok(top > 0 && top < body && body < bottom)
  })
})

describe("reading mode review fixes", () => {
  const read = async (path: string) => {
    const { readFileSync } = await import("node:fs")
    return readFileSync(new URL(`../../${path}`, import.meta.url), "utf8")
  }

  it("uses auto scrolling for reduced motion", () => {
    assert.equal(tocScrollBehavior(true), "auto")
    assert.equal(tocScrollBehavior(false), "smooth")
  })

  it("keeps the toc trigger on the left, away from the right-side CreateFab", async () => {
    const source = await read("components/reading/ReadingMode.tsx")
    assert.match(source, /className="fixed left-4 [^"]*h-11/)
    assert.doesNotMatch(source, /fixed right-4/)
  })

  it("restores hidden chrome when keyboard focus enters it", async () => {
    const source = await read("components/reading/ReadingMode.tsx")
    assert.match(source, /addEventListener\("focusin"/)
    assert.match(source, /closest\("\[data-mobile-chrome\]"\)/)
  })
})
