import Link from "next/link"
import type { ReactNode } from "react"
import { PublicLegalFooter } from "@/components/legal/PublicLegalFooter"

export function PublicDocumentPage({
  children,
  description,
  title,
  updatedAt = "2026年9月2日",
}: {
  children: ReactNode
  description: string
  title: string
  updatedAt?: string
}) {
  return (
    <main className="min-h-dvh bg-primary px-4 py-8 text-text-primary sm:px-6 sm:py-12">
      <div className="mx-auto max-w-3xl">
        <Link
          className="text-sm text-text-muted transition-colors hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
          href="/"
        >
          ← ReNoteへ戻る
        </Link>
        <header className="mt-8 border-b border-border-default pb-8">
          <p className="text-xs font-semibold uppercase tracking-[0.16em] text-text-muted">ReNote</p>
          <h1 className="mt-3 text-3xl font-semibold tracking-tight sm:text-4xl">{title}</h1>
          <p className="mt-4 max-w-2xl text-sm leading-7 text-text-secondary">{description}</p>
          <p className="mt-3 text-xs text-text-muted">最終更新日: {updatedAt}</p>
        </header>
        <div className="mt-8 space-y-10 text-sm leading-7 text-text-secondary">{children}</div>
        <PublicLegalFooter />
      </div>
    </main>
  )
}

export function PublicDocumentSection({
  children,
  title,
}: {
  children: ReactNode
  title: string
}) {
  return (
    <section>
      <h2 className="text-lg font-semibold text-text-primary">{title}</h2>
      <div className="mt-3 space-y-3">{children}</div>
    </section>
  )
}
