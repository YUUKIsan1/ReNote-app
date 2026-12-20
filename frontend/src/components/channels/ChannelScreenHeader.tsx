"use client"

import Link from "next/link"
import { ChevronLeft } from "lucide-react"
import type { ReactNode } from "react"

export function ChannelScreenHeader({
  actions,
  backHref,
  backLabel,
  description,
  title,
}: {
  actions?: ReactNode
  backHref: string
  backLabel: string
  description?: string
  title: string
}) {
  return (
    <header className="flex items-start gap-3 border-b border-border-default pb-5">
      <Link
        aria-label={backLabel}
        className="grid h-10 w-10 shrink-0 place-items-center rounded-md border border-border-default text-text-secondary transition-colors hover:bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
        href={backHref}
      >
        <ChevronLeft aria-hidden className="h-4 w-4" />
      </Link>
      <div className="min-w-0 flex-1">
        <h1 className="truncate text-xl font-semibold text-text-primary">{title}</h1>
        {description ? <p className="mt-1 text-sm leading-6 text-text-muted">{description}</p> : null}
      </div>
      {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
    </header>
  )
}
