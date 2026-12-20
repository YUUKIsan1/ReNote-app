import type { DashboardTask, DashboardMemo } from "@/types/dashboard"
import { TodayCockpit } from "./TodayCockpit"
import { EmptyState } from "./EmptyState"

interface Props {
  tasks: DashboardTask[]
  memos: DashboardMemo[]
  onApproved?: () => void
}

type HeroState = "today" | "empty"

function isToday(iso: string | null, todayKey: string): boolean {
  return iso !== null && iso.startsWith(todayKey)
}

function getHeroState(tasks: DashboardTask[]): HeroState {
  const todayKey = tasks[0]?.created_at.slice(0, 10) ?? ""
  const hasTodayTask = tasks.some(
    (t) =>
      isToday(t.created_at, todayKey) ||
      isToday(t.scheduled_at, todayKey) ||
      isToday(t.approved_at, todayKey),
  )
  return hasTodayTask ? "today" : "empty"
}

export function AdaptiveHero({ tasks, onApproved }: Props) {
  const state = getHeroState(tasks)

  if (state === "today") {
    return <TodayCockpit onApproved={onApproved} tasks={tasks} />
  }
  return <EmptyState />
}
