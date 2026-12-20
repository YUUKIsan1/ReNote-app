import type { MemoComment } from "@/types/memo-comment"
import { apiFetch } from "@/lib/api/client"

export async function fetchMemoComments(memoId: string): Promise<MemoComment[]> {
  const data = await apiFetch<{ comments: MemoComment[] }>(`/api/v1/memos/${memoId}/comments`, {
    cache: "no-store",
  })

  return data.comments
}

export async function createMemoComment(memoId: string, body: string): Promise<MemoComment> {
  const data = await apiFetch<{ comment: MemoComment }>(`/api/v1/memos/${memoId}/comments`, {
    method: "POST",
    body: JSON.stringify({ comment: { body } }),
  })

  return data.comment
}
