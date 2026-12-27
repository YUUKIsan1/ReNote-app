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
