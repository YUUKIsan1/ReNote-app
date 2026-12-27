import type { ChannelMini } from "@/types/channel"
import type { DashboardMemo, DashboardTask } from "@/types/dashboard"
import type { Person } from "@/types/people"
import { apiFetch, apiFetchForOwner, ApiException, readFreshBrowserSessionUserId, readPersistedBrowserSessionUserId } from "@/lib/api/client"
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

export function fetchQuickMemoPage(owner: string, q: string, cursor: string | null, signal: AbortSignal) {
  const params = new URLSearchParams({ scope: "quick", limit: "50" })
  if (q) params.set("q", q)
  if (cursor) params.set("cursor", cursor)
  return apiFetchForOwner<MemoPage>(`/api/v1/memos?${params}`, owner, { cache: "no-store", signal })
}

export interface MemoFilters {
  q?: string
  limit?: number
}

function memosListPath(filters: MemoFilters): string {
  const params = new URLSearchParams()
  if (filters.q?.trim()) params.set("q", filters.q.trim())
  if (filters.limit) params.set("limit", String(filters.limit))
  const query = params.toString()
  return `/api/v1/memos${query ? `?${query}` : ""}`
}

export async function fetchMemos(filters: MemoFilters = {}): Promise<MemoRecord[]> {
  const data = await apiFetch<{ memos: MemoRecord[] }>(memosListPath(filters), {
    cache: "no-store",
  })

  return data.memos
}

// Fetch the list authenticated as the pinned owner: owner check and bearer
// selection happen in one fresh session read, so a response can never carry
// another account's rows.
export async function fetchMemosForOwner(
  ownerUserId: string,
  filters: MemoFilters = {},
): Promise<MemoRecord[]> {
  const data = await apiFetchForOwner<{ memos: MemoRecord[] }>(
    memosListPath(filters),
    ownerUserId,
    { cache: "no-store" },
  )

  return data.memos
}

export async function fetchMemo(id: string, owner?: string): Promise<MemoRecord> {
  const path = `/api/v1/memos/${id}`
  const data = owner === undefined
    ? await apiFetch<{ memo: MemoRecord }>(path, { cache: "no-store" })
    : await apiFetchForOwner<{ memo: MemoRecord }>(path, owner, { cache: "no-store" })
  return data.memo
}

export async function createMemo(input: {
  memo_text: string
  mode: CreateMemoMode
  project_id?: string
  channel_ids?: number[]
}, expectedOwnerId?: string): Promise<MemoRecord> {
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
        ? apiFetchForOwner<{ memo: MemoRecord }>("/api/v1/memos", expectedUserId, {
            method: "POST",
            body,
            headers: { "Idempotency-Key": idempotencyKey },
          })
        : apiFetch<{ memo: MemoRecord }>("/api/v1/memos", {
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
): Promise<MemoRecord> {
  const path = `/api/v1/memos/${id}`
  const body = JSON.stringify({ memo: input })
  const data = owner === undefined
    ? await apiFetch<{ memo: MemoRecord }>(path, { method: "PATCH", body })
    : await apiFetchForOwner<{ memo: MemoRecord }>(path, owner, { method: "PATCH", body })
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
