"use client"

import type { MeRange } from "@/types/me"

const OPTIONS: { value: MeRange; label: string }[] = [
  { value: "7d", label: "7日" },
  { value: "30d", label: "30日" },
  { value: "90d", label: "90日" },
  { value: "all", label: "全期間" },
]

export function RangeToggle({ value, onChange }: { value: MeRange; onChange: (value: MeRange) => void }) {
  return (
    <div className="inline-flex flex-wrap gap-1 rounded-lg border border-border-default bg-primary p-1">
      {OPTIONS.map((option) => (
        <button
          aria-pressed={value === option.value}
          className={`h-8 rounded-md px-3 text-xs font-semibold transition-colors ${
            value === option.value
              ? "bg-brand text-brand-foreground"
              : "text-text-secondary hover:bg-hover hover:text-text-primary"
          }`}
          key={option.value}
          onClick={() => onChange(option.value)}
          type="button"
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}
