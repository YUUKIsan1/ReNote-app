import type { ChannelVisibility } from "@/types/channel"

export const CHANNEL_VISIBILITY_OPTIONS: {
  value: ChannelVisibility
  label: string
  description: string
}[] = [
  {
    value: "invite_only",
    label: "招待制",
    description: "招待した人だけが参加できます",
  },
  {
    value: "open",
    label: "オープン",
    description: "ログインした人が一覧から見つけて参加できます。投稿は参加した人だけが読めます",
  },
]

export function channelVisibility(value: string | undefined): ChannelVisibility {
  return value === "open" ? "open" : "invite_only"
}

export function opensChannelToJoiners(current: ChannelVisibility, next: ChannelVisibility): boolean {
  return current === "invite_only" && next === "open"
}
