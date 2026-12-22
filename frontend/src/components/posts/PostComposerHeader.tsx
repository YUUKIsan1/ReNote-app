"use client"

import Link from "next/link"
import type { ReactNode } from "react"
import { ChevronLeft } from "lucide-react"

export function PostComposerHeader({
  backHref,
  backLabel,
  title,
  action,
}: {
  backHref: string
  backLabel: string
  title: string
  action?: ReactNode
}) {
  return (
    <header className="flex items-center gap-3 border-b border-border-default pb-5">
      <Link
        aria-label={backLabel}
        className="action-icon shrink-0"
        href={backHref}
      >
        <ChevronLeft aria-hidden className="h-4 w-4" />
      </Link>
      <h1 className="truncate text-xl font-semibold text-text-primary">{title}</h1>
      {action ? <div className="ml-auto shrink-0">{action}</div> : null}
    </header>
  )
}
