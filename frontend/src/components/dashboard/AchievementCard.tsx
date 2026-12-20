"use client"

import { useState } from "react"
import { CircularProgress } from "./CircularProgress"
import type { DashboardAchievement, AchievementStats } from "@/types/dashboard"

type Range = "day" | "week" | "month"

const RANGE_LABEL: Record<Range, string> = {
  day: "日",
  week: "週",
  month: "月",
}

const RANGE_PROGRESS_LABEL: Record<Range, string> = {
  day: "TODAY",
  week: "THIS WEEK",
  month: "THIS MONTH",
}

interface Props {
  data: DashboardAchievement
}

function calcPct(stats: AchievementStats): number {
  if (stats.total === 0) return 0
  return (stats.approved / stats.total) * 100
}

export function AchievementCard({ data }: Props) {
  const [range, setRange] = useState<Range>("day")
  const stats = data[range]
  const pct = calcPct(stats)
  const savedHours = (stats.savedMinutes / 60).toFixed(1)

  return (
    <div className="app-surface relative flex h-full flex-col overflow-hidden rounded-2xl p-5 transition-colors duration-200 hover:border-[#3a463e] sm:p-7">
      <div className="pointer-events-none absolute inset-x-0 top-0 h-12 bg-gradient-to-b from-white/[0.025] to-transparent" />

      <div className="relative flex items-center justify-between">
        <p className="text-sm font-medium text-text-secondary">達成率</p>
        <div className="inline-flex rounded-lg border border-border-default bg-secondary p-0.5">
          {(["day", "week", "month"] as const).map((r) => (
            <button
              key={r}
              onClick={() => setRange(r)}
              type="button"
              className={`rounded-md px-3 py-1 text-xs font-medium transition-colors cursor-pointer ${
                range === r
                  ? "bg-card text-text-primary shadow-sm"
                  : "text-text-secondary hover:text-text-primary"
              }`}
            >
              {RANGE_LABEL[r]}
            </button>
          ))}
        </div>
      </div>

      <div className="relative mt-6 flex flex-col items-center gap-7 min-[440px]:flex-row min-[440px]:items-center min-[440px]:gap-8">
        <CircularProgress value={pct} size={128} stroke={9} label={RANGE_PROGRESS_LABEL[range]} />

        <div className="w-full flex-1 space-y-4">
          <Metric
            label="承認"
            value={`${stats.approved} / ${stats.total}`}
          />
          <Metric label="実行中" value={String(stats.inProgress)} />
          <Metric label="節約" value={`+${savedHours}h`} accent />
        </div>
      </div>
    </div>
  )
}

function Metric({
  label,
  value,
  accent,
}: {
  label: string
  value: string
  accent?: boolean
}) {
  return (
    <div className="flex items-baseline justify-between">
      <span className="text-[10px] font-semibold uppercase tracking-[0.18em] text-text-muted">
        {label}
      </span>
      <span
        className={`text-2xl font-light tabular-nums ${
          accent ? "text-status-approved" : "text-text-primary"
        }`}
      >
        {value}
      </span>
    </div>
  )
}
