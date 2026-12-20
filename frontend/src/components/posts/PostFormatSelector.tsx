"use client"

import { FileText, Presentation } from "lucide-react"
import type { PostFormat } from "@/types/document"

const formats: Array<{
  value: PostFormat
  label: string
  description: string
  icon: typeof FileText
}> = [
  {
    value: "article",
    label: "テキスト",
    description: "文章で伝える",
    icon: FileText,
  },
  {
    value: "slide",
    label: "スライド",
    description: "資料のURLを添付する",
    icon: Presentation,
  },
]

export function PostFormatSelector({
  disabled = false,
  value,
  onChange,
}: {
  disabled?: boolean
  value: PostFormat
  onChange: (value: PostFormat) => void
}) {
  return (
    <fieldset disabled={disabled}>
      <legend className="text-sm font-semibold text-text-secondary">投稿形式</legend>
      <div className="mt-2 grid gap-2 sm:grid-cols-2">
        {formats.map((format) => {
          const Icon = format.icon
          const selected = value === format.value

          return (
            <button
              aria-pressed={selected}
              className={`flex min-h-20 items-start gap-3 rounded-xl border p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 disabled:cursor-not-allowed disabled:opacity-60 ${
                selected
                  ? "border-brand/60 bg-brand/10"
                  : "border-border-default bg-card hover:border-brand/30 hover:bg-hover"
              }`}
              key={format.value}
              onClick={() => onChange(format.value)}
              type="button"
            >
              <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg ${
                selected ? "bg-brand text-brand-foreground" : "bg-secondary text-text-muted"
              }`}>
                <Icon aria-hidden className="h-4 w-4" />
              </span>
              <span>
                <span className="block text-sm font-semibold text-text-primary">{format.label}</span>
                <span className="mt-1 block text-xs leading-5 text-text-muted">{format.description}</span>
              </span>
            </button>
          )
        })}
      </div>
    </fieldset>
  )
}
