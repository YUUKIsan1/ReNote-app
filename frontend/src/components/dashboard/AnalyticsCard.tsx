"use client"

import { useState } from "react"
import { CheckCircle2, Clock3, TimerReset } from "lucide-react"
import type { DashboardAchievement } from "@/types/dashboard"

type Range = "day" | "week" | "month"

const RANGE_LABEL: Record<Range, string> = {
  day: "日",
  week: "週",
  month: "月",
}

export function AnalyticsCard({ data }: { data: DashboardAchievement }) {
  const [range, setRange] = useState<Range>("day")
  const stats = data[range]
  const completionRate = stats.total === 0 ? 0 : Math.round((stats.approved / stats.total) * 100)

  return (
    <div className="app-surface rounded-2xl p-5 sm:p-7">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-lg font-semibold text-text-primary">活動の分析</p>
          <p className="mt-1 text-sm text-text-secondary">集中した時間と、終えたタスクを同じ期間で確認します。</p>
        </div>
        <div className="inline-flex rounded-lg border border-border-default bg-secondary p-0.5">
          {(["day", "week", "month"] as const).map((value) => (
            <button
              className={`rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                range === value ? "bg-card text-text-primary shadow-sm" : "text-text-secondary hover:text-text-primary"
              }`}
              key={value}
              onClick={() => setRange(value)}
              type="button"
            >
              {RANGE_LABEL[value]}
            </button>
          ))}
        </div>
      </div>

      <div className="mt-6 grid gap-3 sm:grid-cols-3">
        <AnalyticsMetric
          icon={Clock3}
          label="Focus時間"
          supporting="完了したセッション"
          value={formatMinutes(stats.focusMinutes)}
        />
        <AnalyticsMetric
          icon={CheckCircle2}
          label="タスク完了率"
          supporting={`${stats.approved} / ${stats.total} 件を承認済み`}
          value={`${completionRate}%`}
        />
        <AnalyticsMetric
          icon={TimerReset}
          label="見積時間"
          supporting="承認済みタスクの合計"
          value={formatMinutes(stats.savedMinutes)}
        />
      </div>
    </div>
  )
}

function AnalyticsMetric({
  icon: Icon,
  label,
  supporting,
  value,
}: {
  icon: typeof Clock3
  label: string
  supporting: string
  value: string
}) {
  return (
    <section className="rounded-xl border border-border-default bg-primary p-4">
      <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-brand-muted text-brand">
        <Icon aria-hidden className="h-4 w-4" />
      </span>
      <p className="mt-4 text-xs font-semibold text-text-secondary">{label}</p>
      <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-text-primary">{value}</p>
      <p className="mt-2 text-xs leading-5 text-text-muted">{supporting}</p>
    </section>
  )
}

function formatMinutes(minutes: number) {
  const hours = Math.floor(minutes / 60)
  const remainingMinutes = minutes % 60
  if (hours === 0) return `${remainingMinutes}分`
  return remainingMinutes === 0 ? `${hours}時間` : `${hours}時間${remainingMinutes}分`
}
