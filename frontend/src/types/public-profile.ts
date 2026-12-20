export interface PublicProfilePost {
  id: string
  title: string
  excerpt: string
  slug: string
  post_format: "article" | "slide"
  slide_url: string | null
  published_at: string
}

export interface PublicProfile {
  profile: {
    display_name: string
    username: string
    public_id: string
    initials: string
    bio: string
    avatar_url: string
    social_links: Record<"x" | "github" | "website", string>
    following_count: number
    followers_count: number
  }
  posts: PublicProfilePost[]
}
