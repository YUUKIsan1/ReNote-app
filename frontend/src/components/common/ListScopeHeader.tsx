import type { ReactNode } from "react"
import { Filter } from "lucide-react"

export function ListScopeHeader({
  title,
  scopeLabel,
  filterSummary,
  trailing,
  className = "",
}: {
  title?: string
  scopeLabel: string
  filterSummary?: string | null
  trailing?: ReactNode
  className?: string
}) {
  return (
    <div className={`flex flex-wrap items-center justify-between gap-2 ${className}`.trim()}>
      <div className="min-w-0 flex-1">
        {title && (
          <p className="text-xs font-semibold uppercase tracking-[0.14em] text-text-muted">
            {title}
          </p>
        )}
        <p className={`text-xs font-semibold text-text-secondary ${title ? "mt-1" : ""}`.trim()}>
          {scopeLabel}
        </p>
      </div>
      <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
        {filterSummary && (
          <span className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-full bg-secondary px-2 py-0.5 text-[11px] font-semibold text-text-muted">
            <Filter aria-hidden className="h-3 w-3 shrink-0" />
            <span className="truncate">{filterSummary}</span>
          </span>
        )}
        {trailing}
      </div>
    </div>
  )
}
