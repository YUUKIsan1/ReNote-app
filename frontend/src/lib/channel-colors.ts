import type { ChannelColor } from "@/types/channel"

export const CHANNEL_COLOR_CLASSES: Record<
  ChannelColor,
  { badge: string; dot: string; soft: string }
> = {
  indigo: {
    badge: "border-brand/25 bg-brand-muted text-brand",
    dot: "bg-brand",
    soft: "bg-brand-muted text-brand",
  },
  emerald: {
    badge: "border-status-approved/25 bg-status-approved/10 text-status-approved",
    dot: "bg-status-approved",
    soft: "bg-status-approved/10 text-status-approved",
  },
  amber: {
    badge: "border-status-revising/25 bg-status-revising/10 text-status-revising",
    dot: "bg-status-revising",
    soft: "bg-status-revising/10 text-status-revising",
  },
  rose: {
    badge: "border-status-failed/25 bg-status-failed/10 text-status-failed",
    dot: "bg-status-failed",
    soft: "bg-status-failed/10 text-status-failed",
  },
  sky: {
    badge: "border-info/25 bg-info/10 text-info",
    dot: "bg-info",
    soft: "bg-info/10 text-info",
  },
  violet: {
    badge: "border-brand-hover/25 bg-brand-muted text-brand-hover",
    dot: "bg-brand-hover",
    soft: "bg-brand-muted text-brand-hover",
  },
  slate: {
    badge: "border-border-default bg-hover text-text-secondary",
    dot: "bg-text-muted",
    soft: "bg-hover text-text-secondary",
  },
}

export const CHANNEL_COLOR_LABELS: Record<ChannelColor, string> = {
  indigo: "藍",
  emerald: "緑",
  amber: "黄",
  rose: "赤",
  sky: "空",
  violet: "紫",
  slate: "灰",
}

export const CHANNEL_COLORS: ChannelColor[] = [
  "indigo",
  "emerald",
  "amber",
  "rose",
  "sky",
  "violet",
  "slate",
]
