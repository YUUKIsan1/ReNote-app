import type { ChannelMini } from "@/types/channel"
import type { DashboardMemo, DashboardTask } from "@/types/dashboard"
import type { Person } from "@/types/people"
import { apiFetch, apiFetchForOwner, ApiException, readFreshBrowserSessionUserId, readPersistedBrowserSessionUserId } from "@/lib/api/client"
import { readCachedResponse } from "@/lib/pwa/offline-views"
import { isQueueableSendFailure } from "@/lib/pwa/outbox"
import { createWithOfflineQueue } from "@/lib/pwa/outbox-sync"

export type CreateMemoMode = "delegate" | "quick"
export type MemoRecord = DashboardMemo & {
  offline_pending?: boolean
  project_id?: string | null
  channels?: ChannelMini[]
  is_shared?: boolean
  can_comment?: boolean
  owner?: Person
}

export interface MemoPage {
  memos: MemoRecord[]
  next_cursor?: string | null
  offline?: boolean
}

export async function fetchQuickMemoPage(owner: string, q: string, cursor: string | null, signal: AbortSignal): Promise<MemoPage> {
  const params = new URLSearchParams({ scope: "quick", limit: "50" })
  if (cursor) params.set("cursor", cursor)
  const path = `/api/v1/memos?${params}`
  if (!q) return apiFetchForOwner<MemoPage>(path, owner, { cache: "no-store", signal })

  // Search is a private read. Never send the term through URL, cache or outbox keys.
  try {
    return await apiFetchForOwner<MemoPage>("/api/v1/memos/search", owner, {
      method: "POST", cache: "no-store", signal, body: JSON.stringify({ q, ...(cursor && { cursor }) }),
    })
  } catch (error) {
    if (signal.aborted || cursor || !isQueueableSendFailure(error)) throw error
    const cached = await readCachedResponse(owner, path, q).catch(() => null)
    if (!cached?.data.offline || !Array.isArray(cached.data.memos)) throw error
    const memos = cached.data.memos.flatMap(row => {
      if (typeof row.memo_text !== "string") return []
      return [{
        ...row, memo_text: row.memo_text, status: "stored" as const,
        created_at: typeof row.created_at === "string" ? row.created_at : "",
        project_name: typeof row.project_name === "string" ? row.project_name : null,
        ai_suggestion: null,
      }]
    })
    return { memos, offline: true, next_cursor: null }
  }
}

export async function fetchMemo(id: string, owner?: string, networkOnly = false): Promise<MemoRecord> {
  const read = () => {
    const path = `/api/v1/memos/${id}`
    return owner === undefined
      ? apiFetch<{ memo: MemoRecord }>(path, { cache: "no-store" })
      : apiFetchForOwner<{ memo: MemoRecord }>(path, owner, { cache: "no-store" }, networkOnly)
  }
  const data = await read().catch(error => {
    // Retry a superseded detail once. Never replay the mutation.
    if (error instanceof ApiException && error.error.code === "memo_invalidated") return read()
    throw error
  })
  return data.memo
}

// A successful write can return null when its body has since been protected.
// Callers must reload the visible data, without submitting the write again.
export async function createMemo(input: {
  memo_text: string
  mode: CreateMemoMode
  project_id?: string
  channel_ids?: number[]
}, expectedOwnerId?: string): Promise<MemoRecord | null> {
  const body = JSON.stringify({ memo: input })
  const checkOwner = async (read: () => Promise<string | null>) => {
    const owner = await read()
    if (owner !== expectedOwnerId) throw new ApiException(0, { code: "session_mismatch", message: "アカウントが変わりました。メモを開き直してください。" })
    return owner
  }
  const data = await createWithOfflineQueue(
    { method: "POST", path: "/api/v1/memos", body },
    (idempotencyKey, expectedUserId) =>
      expectedUserId
        ? apiFetchForOwner<{ memo: MemoRecord | null }>("/api/v1/memos", expectedUserId, {
            method: "POST",
            body,
            headers: { "Idempotency-Key": idempotencyKey },
          })
        : apiFetch<{ memo: MemoRecord | null }>("/api/v1/memos", {
            method: "POST",
            body,
            headers: { "Idempotency-Key": idempotencyKey },
          }),
    expectedOwnerId === undefined ? undefined : {
      readUserId: () => checkOwner(readFreshBrowserSessionUserId),
      readOfflineUserId: () => checkOwner(readPersistedBrowserSessionUserId),
    },
  )

  return data.memo
}

export async function updateMemo(
  id: string,
  input: {
    memo_text: string
    project_id?: string
  },
  owner?: string,
): Promise<MemoRecord | null> {
  const path = `/api/v1/memos/${id}`
  const body = JSON.stringify({ memo: input })
  const data = owner === undefined
    ? await apiFetch<{ memo: MemoRecord | null }>(path, { method: "PATCH", body })
    : await apiFetchForOwner<{ memo: MemoRecord | null }>(path, owner, { method: "PATCH", body })
  return data.memo
}

export async function deleteMemo(id: string, owner?: string): Promise<void> {
  const path = `/api/v1/memos/${id}`
  if (owner === undefined) await apiFetch<void>(path, { method: "DELETE" })
  else await apiFetchForOwner<void>(path, owner, { method: "DELETE" })
}

export async function delegateMemo(id: string): Promise<{
  memo: MemoRecord
  task: Pick<DashboardTask, "id" | "title" | "status">
}> {
  return apiFetch<{
    memo: MemoRecord
    task: Pick<DashboardTask, "id" | "title" | "status">
  }>(`/api/v1/memos/${id}/delegate`, {
    method: "POST",
  })
}
