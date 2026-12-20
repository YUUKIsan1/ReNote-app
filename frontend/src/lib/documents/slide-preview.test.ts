import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { readFileSync } from "node:fs"
import {
  describeSlideUrl,
  isAllowedSlideFrameUrl,
  SLIDE_FRAME_ORIGINS,
  slideEmbedUrl,
  slideThumbnailUrl,
} from "./slide-preview.ts"

describe("slideEmbedUrl", () => {
  it("embeds Google Slides edit and published links", () => {
    assert.equal(
      slideEmbedUrl("https://docs.google.com/presentation/d/abc123/edit?usp=sharing"),
      "https://docs.google.com/presentation/d/abc123/embed",
    )
    assert.equal(
      slideEmbedUrl("https://docs.google.com/presentation/d/e/2PACX-xyz/pub"),
      "https://docs.google.com/presentation/d/e/2PACX-xyz/embed",
    )
  })

  it("embeds Canva view links", () => {
    assert.equal(
      slideEmbedUrl("https://www.canva.com/design/DAGexample/view?utm_source=share"),
      "https://www.canva.com/design/DAGexample/view?embed=",
    )
  })

  it("does not embed PDFs in an iframe", () => {
    assert.equal(slideEmbedUrl("https://files.example.com/deck.pdf"), null)
  })

  it("accepts a pasted URL without a scheme", () => {
    assert.equal(
      slideEmbedUrl("docs.google.com/presentation/d/abc123/edit"),
      "https://docs.google.com/presentation/d/abc123/embed",
    )
  })

  it("rejects hosts that are not embeddable", () => {
    assert.equal(slideEmbedUrl("https://example.com/slides"), null)
    assert.equal(slideEmbedUrl("javascript:alert(1)"), null)
  })
})

describe("slideThumbnailUrl", () => {
  it("uses the Google file thumbnail for edit links", () => {
    assert.equal(
      slideThumbnailUrl("https://docs.google.com/presentation/d/abc123/edit?usp=sharing"),
      "https://docs.google.com/presentation/d/abc123/thumbnail",
    )
  })

  it("does not invent thumbnails for published Google, Canva, or PDF links", () => {
    assert.equal(slideThumbnailUrl("https://docs.google.com/presentation/d/e/2PACX-xyz/pub"), null)
    assert.equal(slideThumbnailUrl("https://www.canva.com/design/DAGexample/view"), null)
    assert.equal(slideThumbnailUrl("https://files.example.com/deck.pdf"), null)
  })
})

describe("describeSlideUrl", () => {
  it("classifies Google edit and published links with provider names", () => {
    const edit = describeSlideUrl("https://docs.google.com/presentation/d/abc123/edit")
    assert.equal(edit.kind, "google")
    assert.equal(edit.providerLabel, "Google スライド")
    assert.equal(edit.thumbnailUrl, "https://docs.google.com/presentation/d/abc123/thumbnail")
    const published = describeSlideUrl("https://docs.google.com/presentation/d/e/2PACX-xyz/pub")
    assert.equal(published.kind, "google-published")
    assert.equal(published.thumbnailUrl, null)
    assert.equal(published.embedUrl, "https://docs.google.com/presentation/d/e/2PACX-xyz/embed")
  })

  it("classifies Canva", () => {
    const info = describeSlideUrl("https://www.canva.com/design/DAGexample/view")
    assert.equal(info.kind, "canva")
    assert.equal(info.providerLabel, "Canva")
    assert.ok(info.embedUrl?.startsWith("https://www.canva.com/"))
  })

  it("turns PDFs into a card with the file name and an open link only", () => {
    const info = describeSlideUrl("https://files.example.com/%E8%B3%87%E6%96%99/deck%20v2.pdf?x=1")
    assert.equal(info.kind, "pdf")
    assert.equal(info.embedUrl, null)
    assert.equal(info.fileName, "deck v2.pdf")
    assert.equal(info.openUrl, "https://files.example.com/%E8%B3%87%E6%96%99/deck%20v2.pdf?x=1")
    assert.equal(info.reason, null)
  })

  it("explains unsupported and invalid URLs", () => {
    const unsupported = describeSlideUrl("https://speakerdeck.com/a/b")
    assert.equal(unsupported.kind, "unsupported")
    assert.equal(unsupported.embedUrl, null)
    assert.match(unsupported.reason ?? "", /Google スライド・Canva/)
    const invalid = describeSlideUrl("javascript:alert(1)")
    assert.equal(invalid.kind, "invalid")
    assert.equal(invalid.openUrl, null)
    assert.match(invalid.reason ?? "", /http\(s\)/)
  })

  it("does not treat look-alike hosts as Google or Canva", () => {
    assert.equal(describeSlideUrl("https://docs.google.com.evil.example/presentation/d/abc/edit").kind, "unsupported")
    assert.equal(describeSlideUrl("https://evilcanva.com/design/x/view").kind, "unsupported")
  })
})

describe("slide frame allowlist", () => {
  it("only allows https Google Docs and Canva origins", () => {
    assert.deepEqual([...SLIDE_FRAME_ORIGINS], ["https://docs.google.com", "https://www.canva.com"])
    assert.equal(isAllowedSlideFrameUrl("https://docs.google.com/presentation/d/a/embed"), true)
    assert.equal(isAllowedSlideFrameUrl("https://www.canva.com/design/a/view?embed="), true)
    assert.equal(isAllowedSlideFrameUrl("http://docs.google.com/presentation/d/a/embed"), false)
    assert.equal(isAllowedSlideFrameUrl("https://files.example.com/deck.pdf"), false)
    assert.equal(isAllowedSlideFrameUrl(null), false)
  })

  it("matches the CSP frame-src in next.config.ts", () => {
    const config = readFileSync(new URL("../../../next.config.ts", import.meta.url), "utf8")
    assert.match(config, /"frame-src https:\/\/docs\.google\.com https:\/\/www\.canva\.com"/)
  })
})
