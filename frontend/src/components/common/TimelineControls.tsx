import { useState } from "react"
import { ChevronDown, ChevronLeft, ChevronRight } from "lucide-react"
import { formatOverviewDate } from "@/lib/projects/overview-summary"
import { shiftTimeline, timelineWindow, type TimelineRange } from "@/lib/projects/timeline"

export const TIMELINE_CONTROL = "inline-flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-lg border border-border-default px-3 text-sm font-medium text-text-secondary hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand disabled:opacity-50"
const RANGES = [{ id: "2w", label: "2週間" }, { id: "1m", label: "1か月" }, { id: "3m", label: "3か月" }] as const

export function useTimelinePeriod() {
  const [range, setRange] = useState<TimelineRange>("2w")
  const [anchor, setAnchor] = useState(() => new Date())
  const period = timelineWindow(anchor, range)
  return { anchor, period, range, setRange, setAnchor }
}

type ControlsProps = ReturnType<typeof useTimelinePeriod> & { hideMobileDates?: boolean }

export function TimelineControls({ period, range, setRange, setAnchor, hideMobileDates }: ControlsProps) {
  return (
    <div className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <p aria-live="polite" className={`text-sm font-medium tabular-nums text-text-primary ${hideMobileDates ? "sr-only md:not-sr-only" : ""}`}>{formatOverviewDate(period.start.toISOString())}〜{formatOverviewDate(period.days.at(-1)!.toISOString())}</p>
      <div className="flex w-full flex-wrap items-center justify-between gap-2 md:w-auto md:gap-3">
        <div className="flex gap-1">
          <button className={TIMELINE_CONTROL} onClick={() => setAnchor(shiftTimeline(period.start, range, -1))} type="button">
            <ChevronLeft aria-hidden className="size-4" /><span className="sr-only">前へ</span>
          </button>
          <button className={TIMELINE_CONTROL} onClick={() => setAnchor(shiftTimeline(period.start, range, 1))} type="button">
            <ChevronRight aria-hidden className="size-4" /><span className="sr-only">次へ</span>
          </button>
        </div>
        <div className="relative shrink-0">
          <select
            aria-label="タイムラインの表示範囲"
            className="h-11 w-28 cursor-pointer appearance-none rounded-lg border border-border-default bg-card pl-3 pr-9 text-base font-medium text-text-primary hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand md:text-sm"
            onChange={event => setRange(event.currentTarget.value as TimelineRange)}
            value={range}
          >
            {RANGES.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
          </select>
          <ChevronDown aria-hidden className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-text-secondary" />
        </div>
      </div>
    </div>
  )
}

// Give each tick the same width as the days it represents, including short months.
export function axisTicks(days: Date[]) {
  const ticks = []
  for (let index = 0; index < days.length;) {
    const day = days[index]
    const month = days.length > 31
    let size = 1
    if (month) size = new Date(day.getFullYear(), day.getMonth() + 1, 0).getDate()
    else if (days.length > 14) {
      // Merge February's short final interval so each label has at least five cells.
      const remaining = days.length - index
      size = remaining < 10 ? remaining : 5
    }
    const label = month ? `${day.getMonth() + 1}月` : size === 1 ? day.getDate() : `${day.getDate()}–${index + size}`
    ticks.push({ index, size, label })
    index += size
  }
  return ticks
}

export function TimelineAxis({ ticks, todayIndex, dayCount }: {
  ticks: ReturnType<typeof axisTicks>
  todayIndex: number
  dayCount: number
}) {
  return (
    <div className="relative mt-2 flex text-center text-xs leading-5 text-text-secondary max-[374px]:tracking-tight">
      {ticks.map(({ index, size, label }) => <span key={index} style={{ width: `${100 * size / dayCount}%` }}
        aria-current={todayIndex === index && size === 1 ? "date" : undefined}
        className={`shrink-0 whitespace-nowrap ${size > 1 ? "border-l border-border-default" : ""} ${size === 1 && todayIndex === index ? "rounded bg-brand font-semibold text-brand-foreground" : ""}`}>
        {label}
      </span>)}
      {todayIndex >= 0 && dayCount > 14 && <span aria-current="date" aria-label="今日" className="absolute -bottom-1 h-1 w-1 -translate-x-1/2 rounded-full bg-brand" style={{ left: `${(todayIndex + 0.5) * 100 / dayCount}%` }} />}
    </div>
  )
}
