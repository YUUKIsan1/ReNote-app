import { Compass } from "lucide-react"
import type { DashboardInsight } from "@/types/dashboard"

interface Props {
  insight: DashboardInsight | null
}

export function InsightCard({ insight }: Props) {
  if (!insight) return null

  return (
    <div className="app-surface relative flex h-full flex-col overflow-hidden rounded-2xl p-5 transition-colors duration-200 hover:border-[#3a463e] sm:p-7">
      <div className="pointer-events-none absolute inset-x-0 top-0 h-12 bg-gradient-to-b from-white/[0.025] to-transparent" />
      <div className="relative">
        <div className="flex items-center gap-2">
          <span className="grid h-8 w-8 place-items-center rounded-lg border border-[#304436] bg-brand-muted">
            <Compass className="h-3.5 w-3.5 text-brand" />
          </span>
          <span className="text-[10px] font-semibold uppercase tracking-[0.18em] text-text-muted">
            Context
          </span>
        </div>
        <p className="mt-5 text-sm leading-7 text-text-secondary">
          {insight.text}
        </p>
      </div>
    </div>
  )
}
