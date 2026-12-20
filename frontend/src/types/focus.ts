import type { ChannelMini } from "@/types/channel"

export type FocusSessionStatus = "running" | "paused" | "completed"

export interface FocusSession {
  id: string
  status: FocusSessionStatus
  planned_seconds: number
  elapsed_seconds: number
  started_at: string
  paused_at: string | null
  ended_at: string | null
  channel: ChannelMini | null
  task: { id: string; title: string } | null
  user?: {
    id: string
    username?: string
    display_name?: string
    initials: string
  }
}

export interface FocusHeatmapCell {
  date: string
  seconds: number
}

export interface FocusSummary {
  today_seconds: number
  week_seconds: number
  total_seconds: number
  streak: number
  heatmap: FocusHeatmapCell[]
}

export interface FocusState {
  active_session: FocusSession | null
  active_members: FocusSession[]
  summary?: FocusSummary
}
