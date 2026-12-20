import type { ReactNode } from "react"

export type StatusChipTone = "neutral" | "brand" | "success" | "pending" | "failed"

const TONE_CLASS_NAMES: Record<StatusChipTone, string> = {
  neutral: "bg-secondary text-text-muted",
  brand: "bg-brand-muted text-brand",
  pending: "bg-status-pending/10 text-status-pending",
  success: "bg-status-success/10 text-status-success",
  failed: "bg-status-failed/10 text-status-failed",
}

export function StatusChip({
  label,
  tone = "neutral",
}: {
  label: string
  tone?: StatusChipTone
}) {
  return (
    <span
      className={`inline-flex min-w-0 max-w-full items-center rounded-full px-2 py-0.5 text-[11px] font-semibold ${TONE_CLASS_NAMES[tone]}`}
    >
      <span className="truncate">{label}</span>
    </span>
  )
}

export function StatusChipRow({ children }: { children: ReactNode }) {
  return <span className="flex min-w-0 max-w-full flex-wrap gap-1.5">{children}</span>
}
