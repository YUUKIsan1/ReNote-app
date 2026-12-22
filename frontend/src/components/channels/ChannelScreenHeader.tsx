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
        className="action-icon shrink-0"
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
