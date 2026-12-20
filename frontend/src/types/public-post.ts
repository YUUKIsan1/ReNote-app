export interface PublicPost {
  post: {
    id: string
    title: string
    body: string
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
}
