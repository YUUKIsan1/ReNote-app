export type PublicLegalLink = {
  href: "/privacy" | "/terms" | "/contact"
  label: string
}

/** Destinations exposed from every public legal footer. */
export const PUBLIC_LEGAL_LINKS: PublicLegalLink[] = [
  { href: "/privacy", label: "プライバシー" },
  { href: "/terms", label: "利用規約" },
  { href: "/contact", label: "お問い合わせ" },
]
