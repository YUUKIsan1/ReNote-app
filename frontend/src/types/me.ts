import type { ChannelColor, ChannelMini } from "@/types/channel"

export type MeRange = "7d" | "30d" | "90d" | "all"
export type MeTab = "overview" | "activity" | "channels"

export interface HeaderProfile {
  avatar_url: string
  initials: string
}

export interface MeUser {
  id: string
  email: string
  display_name: string
  bio: string
  username?: string
  public_id?: string
  initials: string
  avatar_url: string
  social_links: Record<"x" | "github" | "website", string>
  notifications_enabled: boolean
  pilot_statement: string
  created_at: string
  last_seen_at: string
}

export interface MeInstrument {
  value: number
  label: string
  trend_pct: number
}

export interface MeFlight {
  id: string
  kind: "approved" | "revising" | "stored" | "created" | "ai_sugg" | "pending" | "in_progress" | "waiting_approval" | "failed"
  title: string
  channel: ChannelMini | null
  created_at: string
  href: string
}

export interface MeHeatmapCell {
  date: string
  judgment_count: number
  delegation_count: number
  memo_count: number
}

export interface MeChannelDistribution {
  id: number | null
  name: string
  slug: string | null
  color: ChannelColor
  memo_count: number
  task_count: number
  approved_count: number
  total_events: number
  percentage: number
}

export interface MeData {
  user: MeUser
  range: MeRange
  instruments: {
    judgments: MeInstrument
    delegated: MeInstrument
    revisions_median: MeInstrument
    memos_kept: MeInstrument
  }
  streak: number
  pinned_channels: (ChannelMini & { memo_count: number })[]
  recent_flights: MeFlight[]
  ai_balance: {
    you: { value: number; percentage: number }
    ai: { value: number; percentage: number }
  }
  heatmap: MeHeatmapCell[]
  timeline: MeFlight[]
  channel_distribution: MeChannelDistribution[]
}
