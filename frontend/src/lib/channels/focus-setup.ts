export const DEFAULT_FOCUS_MINUTES = 25
export const DEFAULT_BREAK_MINUTES = 5
export const DEFAULT_DAILY_GOAL_MINUTES = 75

export const FOCUS_MINUTE_STEP = 5
export const BREAK_MINUTE_STEP = 1
export const DAILY_GOAL_MINUTE_STEP = 25

export const FOCUS_MINUTE_RANGE = { min: 5, max: 120 }
export const BREAK_MINUTE_RANGE = { min: 1, max: 30 }
export const DAILY_GOAL_MINUTE_RANGE = { min: 25, max: 240 }

export type ChannelFocusSetup = {
  focusMinutes: number
  breakMinutes: number
  dailyGoalMinutes: number
}

export function clampMinutes(value: number, range: { min: number; max: number }): number {
  if (!Number.isFinite(value)) return range.min
  return Math.min(range.max, Math.max(range.min, Math.round(value)))
}

export function stepMinutes(
  value: number,
  delta: number,
  range: { min: number; max: number },
): number {
  return clampMinutes(value + delta, range)
}

export function normalizeFocusSetup(input?: Partial<ChannelFocusSetup> | null): ChannelFocusSetup {
  return {
    focusMinutes: clampMinutes(input?.focusMinutes ?? DEFAULT_FOCUS_MINUTES, FOCUS_MINUTE_RANGE),
    breakMinutes: clampMinutes(input?.breakMinutes ?? DEFAULT_BREAK_MINUTES, BREAK_MINUTE_RANGE),
    dailyGoalMinutes: clampMinutes(
      input?.dailyGoalMinutes ?? DEFAULT_DAILY_GOAL_MINUTES,
      DAILY_GOAL_MINUTE_RANGE,
    ),
  }
}

export function plannedSeconds(focusMinutes: number): number {
  return clampMinutes(focusMinutes, FOCUS_MINUTE_RANGE) * 60
}

export function setCount(dailyGoalMinutes: number, focusMinutes: number): number {
  const focus = Math.max(1, focusMinutes)
  return Math.max(1, Math.round(dailyGoalMinutes / focus))
}

export function dailyFocusProgress(input: {
  todaySeconds: number
  sessionElapsedSeconds: number
  dailyGoalMinutes: number
  focusMinutes: number
}): {
  todayMinutes: number
  goalMinutes: number
  remainingMinutes: number
  currentSet: number
  totalSets: number
} {
  const todayMinutes = Math.floor((input.todaySeconds + input.sessionElapsedSeconds) / 60)
  const totalSets = setCount(input.dailyGoalMinutes, input.focusMinutes)
  const currentSet = Math.min(
    totalSets,
    Math.max(1, Math.floor(todayMinutes / Math.max(1, input.focusMinutes)) + 1),
  )
  return {
    todayMinutes,
    goalMinutes: input.dailyGoalMinutes,
    remainingMinutes: Math.max(0, input.dailyGoalMinutes - todayMinutes),
    currentSet,
    totalSets,
  }
}

export function formatClock(date: Date): string {
  return `${date.getHours().toString().padStart(2, "0")}:${date.getMinutes().toString().padStart(2, "0")}`
}

export function sessionEndAt(now: Date, remainingSeconds: number): Date {
  return new Date(now.getTime() + remainingSeconds * 1000)
}

export function formatCountdown(totalSeconds: number): string {
  const absolute = Math.max(0, Math.floor(totalSeconds))
  const minutes = Math.floor(absolute / 60).toString().padStart(2, "0")
  const seconds = (absolute % 60).toString().padStart(2, "0")
  return `${minutes}:${seconds}`
}

export function formatSignedTimer(totalSeconds: number): string {
  const sign = totalSeconds < 0 ? "-" : "+"
  return `${sign}${formatCountdown(Math.abs(totalSeconds))}`
}

export const FOCUS_SETUP_STORAGE_PREFIX = "renote.channel-focus-setup."

export function focusSetupStorageKey(slug: string): string {
  return `${FOCUS_SETUP_STORAGE_PREFIX}${slug}`
}

export function readFocusSetup(slug: string) {
  try {
    return normalizeFocusSetup(JSON.parse(window.sessionStorage.getItem(focusSetupStorageKey(slug)) ?? "null"))
  } catch {
    return normalizeFocusSetup()
  }
}

export function saveFocusSetup(slug: string, setup: ChannelFocusSetup) {
  try {
    window.sessionStorage.setItem(focusSetupStorageKey(slug), JSON.stringify(setup))
  } catch {
    // A timer can still run when storage is unavailable.
  }
}
