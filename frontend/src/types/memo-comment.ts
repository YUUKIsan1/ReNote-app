export interface MemoCommentAuthor {
  id: string
  username?: string
  public_id?: string
  initials: string
}

export interface MemoComment {
  id: string
  body: string
  created_at: string
  author: MemoCommentAuthor
}
