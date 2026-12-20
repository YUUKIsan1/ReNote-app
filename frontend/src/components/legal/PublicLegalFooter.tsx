import Link from "next/link"
import { PUBLIC_LEGAL_LINKS } from "@/lib/public-legal-links"

export function PublicLegalLinks() {
  return (
    <nav aria-label="法務・サポート" className="flex flex-wrap justify-center gap-x-4 gap-y-2">
      {PUBLIC_LEGAL_LINKS.map((link) => (
        <Link
          className="transition-colors hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
          href={link.href}
          key={link.href}
        >
          {link.label}
        </Link>
      ))}
    </nav>
  )
}

export function PublicLegalFooter() {
  return (
    <footer className="mt-16 border-t border-border-default pt-6 text-center text-xs text-text-muted">
      <PublicLegalLinks />
      <p className="mt-4">© 2026 ReNote</p>
    </footer>
  )
}
