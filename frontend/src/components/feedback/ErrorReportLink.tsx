"use client"

import { ExternalLink } from "lucide-react"
import {
  buildErrorReportUrl,
  isErrorReportEnabled,
  type ErrorReportContext,
} from "@/lib/error-report"

type ErrorReportLinkProps = {
  context?: ErrorReportContext
  className?: string
  children?: string
}

export function ErrorReportLink({
  context,
  className,
  children = "問題を報告する",
}: ErrorReportLinkProps) {
  if (!isErrorReportEnabled()) return null

  const href = buildErrorReportUrl({
    message: context?.message,
    path: context?.path ?? (typeof window !== "undefined" ? window.location.href : null),
    digest: context?.digest,
  })
  if (!href) return null

  return (
    <a
      className={
        className ??
        "inline-flex h-10 items-center justify-center gap-2 rounded-md border border-border-default px-4 text-sm font-semibold text-text-secondary transition-colors hover:bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
      }
      href={href}
      rel="noreferrer"
      target="_blank"
    >
      {children}
      <ExternalLink aria-hidden className="h-4 w-4" />
    </a>
  )
}
