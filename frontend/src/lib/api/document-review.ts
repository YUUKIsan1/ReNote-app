import { apiFetchForOwner } from "@/lib/api/client"
import { resolveConfiguredApiBaseUrl } from "@/lib/api/api-routing"

export type ReviewComment = {
  id: string
  section_key: string
  section_excerpt: string
  author_name: string
  body: string
  status: "open" | "resolved"
  created_at: string
  is_owner: boolean
  resolved_at?: string | null
}
export type ReviewShare = {
  version: string
  share_slug: string
  allow_comments: boolean
  expires_at: string | null
  created_at: string
  expired: boolean
}
export type ReviewState = {
  share: ReviewShare | null
  comments: ReviewComment[]
  unresolved_count: number
}
export type PublicReview = {
  title: string
  body: string
  updated_at: string
  allow_comments: boolean
  expires_at: string | null
  author: { display_name: string }
  comments: ReviewComment[]
}
export type ReviewSettings = {
  expected_version?: string
  expires_in?: "7d" | "30d" | "never"
  allow_comments?: boolean
  reissue?: boolean
}
export function reviewOwnerPath(id: string) {
  return `/api/v1/documents/${encodeURIComponent(id)}/review_share`
}
export function fetchReviewState(
  id: string,
  owner: string,
  signal?: AbortSignal,
) {
  return apiFetchForOwner<ReviewState>(reviewOwnerPath(id), owner, {
    cache: "no-store",
    signal,
  })
}
export function changeReviewShare(
  id: string,
  owner: string,
  method: "POST" | "PATCH" | "DELETE",
  input?: ReviewSettings,
) {
  if (method === "POST")
    return apiFetchForOwner<ReviewState>(reviewOwnerPath(id), owner, {
      method: "POST",
      cache: "no-store",
      body: JSON.stringify(input),
    })
  if (method === "PATCH")
    return apiFetchForOwner<ReviewState>(reviewOwnerPath(id), owner, {
      method: "PATCH",
      cache: "no-store",
      body: JSON.stringify(input),
    })
  return apiFetchForOwner<ReviewState>(reviewOwnerPath(id), owner, {
    method: "DELETE",
    cache: "no-store",
    body: JSON.stringify(input),
  })
}
export function changeReviewComment(
  id: string,
  owner: string,
  commentId: string,
  status?: "open" | "resolved",
) {
  const path = `/api/v1/documents/${encodeURIComponent(id)}/review_comments/${encodeURIComponent(commentId)}`
  if (status)
    return apiFetchForOwner<ReviewState>(path, owner, {
      method: "PATCH",
      cache: "no-store",
      body: JSON.stringify({ status }),
    })
  return apiFetchForOwner<ReviewState>(path, owner, {
    method: "DELETE",
    cache: "no-store",
  })
}
export type ReviewPostingPermit = { owner: string; signal: AbortSignal }

export async function sendReviewComment(
  slug: string,
  viewer: string | null,
  input: {
    section_key: string
    section_excerpt: string
    body: string
    author_name?: string
  },
  permit?: ReviewPostingPermit,
) {
  const path = `/api/v1/public/shares/${encodeURIComponent(slug)}/comments`
  if (viewer) {
    if (!permit || permit.owner !== viewer || permit.signal.aborted)
      throw new Error("アプリロックを解除してから投稿してください")
    return apiFetchForOwner<ReviewComment>(path, viewer, {
      signal: permit.signal,
      method: "POST",
      cache: "no-store",
      body: JSON.stringify(input),
    })
  }
  const response = await fetch(
    resolveConfiguredApiBaseUrl(path, { method: "POST" }) + path,
    {
      method: "POST",
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    },
  )
  if (!response.ok)
    throw new Error(
      response.status === 429
        ? "投稿が続いています。少し待ってからお試しください"
        : response.status === 404
          ? "このリンクは使えないか、期限が切れています"
          : response.status === 403
            ? "コメントは受け付けていません"
            : "コメントを送信できませんでした。入力内容と接続を確認してください",
    )
  return (await response.json()) as ReviewComment
}
