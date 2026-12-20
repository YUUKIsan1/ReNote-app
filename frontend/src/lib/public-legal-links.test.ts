import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { PUBLIC_LEGAL_LINKS } from "./public-legal-links.ts"

describe("public legal footer links", () => {
  it("offers privacy, terms, and contact as the only destinations", () => {
    assert.deepEqual(
      PUBLIC_LEGAL_LINKS.map((link) => ({ href: link.href, label: link.label })),
      [
        { href: "/privacy", label: "プライバシー" },
        { href: "/terms", label: "利用規約" },
        { href: "/contact", label: "お問い合わせ" },
      ],
    )
  })

  it("keeps every public policy route reachable from the footer", () => {
    assert.equal(PUBLIC_LEGAL_LINKS.some((link) => link.href === "/privacy"), true)
    assert.equal(PUBLIC_LEGAL_LINKS.some((link) => link.href === "/terms"), true)
    assert.equal(PUBLIC_LEGAL_LINKS.some((link) => link.href === "/contact"), true)
  })
})
