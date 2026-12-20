import { ArrowDown, ArrowUp, Minus } from "lucide-react"
import type { MeData } from "@/types/me"

const INSTRUMENTS = [
  ["judgments", "判断", "承認した回数"],
  ["delegated", "AI 委託", "AI に任せた量"],
  ["revisions_median", "修正", "中央値"],
  ["memos_kept", "保存メモ", "残した記録"],
] as const

export function CockpitInstruments({ data }: { data: MeData }) {
  return (
    <section className="grid gap-3 md:grid-cols-4">
      {INSTRUMENTS.map(([key, label, description]) => {
        const item = data.instruments[key]
        return (
          <article className="rounded-xl border border-border-default bg-card p-4" key={key}>
            <div className="min-h-10">
              <p className="text-sm font-semibold text-text-primary">{label}</p>
              <p className="mt-1 text-[11px] text-text-muted">{description}</p>
            </div>
            <p className="mt-3 text-3xl font-semibold text-text-primary tabular-nums">{item.value}</p>
            <div className="mt-3 flex items-center justify-between gap-3 text-xs">
              <span className="text-text-muted">{item.label}</span>
              <Trend value={item.trend_pct} />
            </div>
          </article>
        )
      })}
    </section>
  )
}

function Trend({ value }: { value: number }) {
  const Icon = value > 0 ? ArrowUp : value < 0 ? ArrowDown : Minus
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-border-default bg-primary px-2 py-0.5 text-text-secondary">
      <Icon className={`h-3 w-3 ${value > 0 ? "text-status-approved" : ""}`} />
      {Math.abs(value)}%
    </span>
  )
}
