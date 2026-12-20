export type ChannelListScreen = "loading" | "error" | "empty" | "list"

export function channelListScreen(input: {
  error: string | null
  loading: boolean
  channelCount: number
}): ChannelListScreen {
  if (input.loading) return "loading"
  if (input.error && input.channelCount === 0) return "error"
  if (input.channelCount === 0) return "empty"
  return "list"
}

export function featuredHomeChannel<T extends { current_user_role: "owner" | "member"; pinned: boolean }>(
  channels: T[],
): T | null {
  const owned = channels.filter((channel) => channel.current_user_role === "owner")
  const pinned = owned.filter((channel) => channel.pinned)
  return pinned[0] ?? owned[0] ?? channels[0] ?? null
}

export function homeListChannels<T extends { id: number }>(channels: T[], featured: T | null): T[] {
  if (!featured) return channels
  return channels.filter((channel) => channel.id !== featured.id)
}
