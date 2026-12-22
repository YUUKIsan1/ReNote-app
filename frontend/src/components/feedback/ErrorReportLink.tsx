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
      className={className ?? "action-secondary"}
      href={href}
      rel="noreferrer"
      target="_blank"
    >
      {children}
      <ExternalLink aria-hidden className="h-4 w-4" />
    </a>
  )
}
