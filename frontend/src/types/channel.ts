export type ChannelColor = "indigo" | "emerald" | "amber" | "rose" | "sky" | "violet" | "slate"

export type ChannelVisibility = "invite_only" | "open"

export interface Channel {
  id: number
  name: string
  slug: string
  description: string
  color: ChannelColor
  visibility: ChannelVisibility
  pinned: boolean
  position: number
  memo_count: number
  member_count: number
  current_user_role: "owner" | "member"
  owner: ChannelPerson
  created_at: string
  updated_at: string
}

export interface ChannelPerson {
  id: string
  username?: string
  public_id?: string
  display_name?: string
  initials: string
}

export interface ChannelMembership {
  id: number
  role: "owner" | "member"
  user: ChannelPerson
}

export interface ChannelMini {
  id: number
  name: string
  slug: string
  color: ChannelColor
}

export type ChannelSuggestionSource = "user" | "ai_suggested" | "ai_approved"

export interface MemoChannel {
  id: number
  memo_id: string
  channel_id: number
  source: ChannelSuggestionSource
  confidence: number | null
}

export interface ChannelSuggestion {
  id: number
  memo: { id: string; body_preview: string }
  channel: ChannelMini
  confidence: number
  created_at: string
}

export interface OpenChannel {
  name: string
  slug: string
  description: string
  color: ChannelColor
  owner_name: string
  member_count: number
}

export interface ChannelFormValues {
  name: string
  description?: string
  color: ChannelColor
  visibility: ChannelVisibility
  pinned: boolean
}
