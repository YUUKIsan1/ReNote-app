import { LockKeyhole } from "lucide-react"

export function ProtectionBadge() {
  return <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-brand">
    <LockKeyhole size={14} aria-hidden />保護中
  </span>
}
