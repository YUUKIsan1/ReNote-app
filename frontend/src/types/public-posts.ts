export interface PublicPostCard {
  id: string
  title: string
  excerpt: string
  post_format: "article" | "slide"
  slide_url?: string | null
  slug: string
  tags: string[]
  published_at: string
  author: {
    display_name: string
    username: string
    public_id: string
    initials: string
  }
}

export interface PublicPostsPage {
  posts: PublicPostCard[]
  meta: {
    page: number
    per_page: number
    total: number
    has_more: boolean
  }
}
