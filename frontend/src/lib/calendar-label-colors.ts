import type { ChannelColor } from "@/types/channel"
import { CHANNEL_COLOR_CLASSES, CHANNEL_COLORS } from "@/lib/channel-colors"

export type CalendarLabelColor = ChannelColor | "brand" | "muted"

export const CALENDAR_LABEL_COLORS: CalendarLabelColor[] = [
  "indigo",
  "emerald",
  "amber",
  "rose",
  "sky",
  "violet",
  "slate",
]

const LEGACY_COLOR_CLASSES: Record<
  "brand" | "muted",
  { badge: string; chip: string; soft: string; dot: string }
> = {
  brand: {
    badge: "border-brand/25 bg-brand-muted text-brand",
    chip: "bg-brand-muted text-brand hover:bg-brand hover:text-white",
    soft: "bg-brand-muted text-brand",
    dot: "bg-brand",
  },
  muted: {
    badge: "border-border-default bg-sidebar-active text-text-secondary",
    chip: "bg-sidebar-active text-text-secondary",
    soft: "bg-sidebar-active text-text-secondary",
    dot: "bg-text-muted",
  },
}

function normalizeColor(color: string): CalendarLabelColor {
  if (color === "brand" || color === "muted") return color
  if ((CHANNEL_COLORS as string[]).includes(color)) return color as ChannelColor
  return "indigo"
}

export function calendarLabelColorClasses(color: string) {
  const normalized = normalizeColor(color)

  if (normalized === "brand" || normalized === "muted") {
    return LEGACY_COLOR_CLASSES[normalized]
  }

  const channel = CHANNEL_COLOR_CLASSES[normalized]
  return {
    badge: channel.badge,
    chip: `${channel.soft} hover:opacity-90`,
    soft: channel.soft,
    dot: channel.dot,
  }
}
