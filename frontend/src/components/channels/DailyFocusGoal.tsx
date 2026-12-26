import { DAILY_GOAL_MINUTE_RANGE, DAILY_GOAL_MINUTE_STEP } from "@/lib/channels/focus-setup"

const { min, max } = DAILY_GOAL_MINUTE_RANGE
const goals = Array.from({ length: (max - min) / DAILY_GOAL_MINUTE_STEP + 1 }, (_, i) => min + i * DAILY_GOAL_MINUTE_STEP)

export function DailyFocusGoal({ minutes, onChange }: { minutes: number; onChange: (minutes: number) => void }) {
  return (
    <label className="flex flex-wrap items-center justify-between gap-2 text-sm font-semibold text-text-primary">
      今日の集中目標
      <select
        aria-label="今日の集中目標"
        className="min-h-11 min-w-24 rounded-lg border border-border-default bg-primary px-3 text-base tabular-nums text-text-primary"
        value={minutes}
        onChange={event => onChange(Number(event.target.value))}
      >
        {!goals.includes(minutes) && <option value={minutes}>{minutes}分</option>}
        {goals.map(goal => <option key={goal} value={goal}>{goal}分</option>)}
      </select>
    </label>
  )
}
