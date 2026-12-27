import { createWithOfflineQueue } from "@/lib/pwa/outbox-sync"
import { enqueueOutbox, QueuedOfflineError } from "@/lib/pwa/outbox"
import { queuedCreation } from "@/lib/pwa/offline-views"
import { apiFetch, apiFetchForOwner } from "@/lib/api/client"

export type JournalMode = "focus" | "inner"

export type JournalEntry = {
  offline_pending?: boolean
  id: string
  entry_date: string
  mode: JournalMode
  title: string
  body: string
  created_at: string
  updated_at: string
}

export type JournalEntryInput = {
  entry_date: string
  mode: JournalMode
  title?: string
  body: string
}

export async function fetchJournalEntries(params?: {
  date?: string
  from?: string
  to?: string
  mode?: JournalMode
}): Promise<JournalEntry[]> {
  const search = new URLSearchParams()
  if (params?.date) search.set("date", params.date)
  if (params?.from) search.set("from", params.from)
  if (params?.to) search.set("to", params.to)
  if (params?.mode) search.set("mode", params.mode)
  const query = search.toString()
  const path = query ? `/api/v1/journal_entries?${query}` : "/api/v1/journal_entries"

  const data = await apiFetch<{ journal_entries: JournalEntry[] }>(path, {
    cache: "no-store",
  })

  return data.journal_entries
}

export async function fetchJournalEntryCounts(range: { from: string; to: string }, signal: AbortSignal, request: typeof apiFetch) {
  const params = new URLSearchParams({ ...range, summary: "counts" })
  const data = await request<{ journal_entry_counts: Record<string, number> }>(
    `/api/v1/journal_entries?${params}`, { cache: "no-store", signal },
  )
  return data.journal_entry_counts
}

export async function fetchJournalEntryDates(params: {
  from: string
  to: string
}): Promise<string[]> {
  const search = new URLSearchParams({
    from: params.from,
    to: params.to,
    summary: "dates",
  })
  const data = await apiFetch<{ journal_entry_dates: string[] }>(
    `/api/v1/journal_entries?${search.toString()}`,
    { cache: "no-store" },
  )

  return data.journal_entry_dates
}

export async function createJournalEntry(input: JournalEntryInput): Promise<JournalEntry> {
  const path = "/api/v1/journal_entries"
  const body = JSON.stringify({ journal_entry: input })
  let pending: JournalEntry | undefined
  try {
    const data = await createWithOfflineQueue({ method: "POST", path: path, body }, (key, owner) => {
      const headers = { "Idempotency-Key": key }
      return owner ? apiFetchForOwner<{ journal_entry: JournalEntry }>(path, owner, { method: "POST", body, headers })
        : apiFetch<{ journal_entry: JournalEntry }>(path, { method: "POST", body, headers })
    }, {
      enqueue: async (owner, item) => {
        await enqueueOutbox(owner, item)
        pending = queuedCreation({ ...item, createdAt: Date.now() }, "journal_entries") as JournalEntry
      },
    })
    return data.journal_entry
  } catch (error) {
    if (error instanceof QueuedOfflineError && pending) return pending
    throw error
  }
}

export async function updateJournalEntry(
  id: string,
  input: Partial<JournalEntryInput>,
): Promise<JournalEntry> {
  const data = await apiFetch<{ journal_entry: JournalEntry }>(`/api/v1/journal_entries/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ journal_entry: input }),
  })

  return data.journal_entry
}

export async function deleteJournalEntry(id: string): Promise<void> {
  await apiFetch<void>(`/api/v1/journal_entries/${id}`, {
    method: "DELETE",
  })
}

export type ReviewPeriod = "week" | "month"

type ProjectCount = { project_id: string | null; project_name: string; completed_count: number }
type CompletedTask = Omit<ProjectCount, "completed_count"> & { id: string; title: string; completed_on: string }

export type JournalReview = {
  period: ReviewPeriod
  from: string
  to: string
  time_zone: "Asia/Tokyo"
  tasks: {
    completed_count: number
    truncated: boolean
    items: CompletedTask[]
    by_project: ProjectCount[]
    days: { date: string; completed_count: number }[]
  }
  focus: { total_seconds: number; days: { date: string; seconds: number }[] }
  journal: {
    entry_count: number
    recorded_day_count: number
    days: { date: string; entry_count: number }[]
    items: (Pick<JournalEntry, "id" | "entry_date" | "mode" | "title"> & { excerpt: string })[]
    goal_candidates: { date: string; text: string }[]
  }
  documents: {
    created_count: number
    updated_count: number
    items: { id: string; title: string; created_in_period: boolean; updated_in_period: boolean; protection_enabled: boolean }[]
  }
}

export async function fetchJournalReview(period: ReviewPeriod, anchor: string, owner: string) {
  const query = new URLSearchParams({ period, anchor })
  const data = await apiFetchForOwner<{ journal_review: JournalReview }>(
    `/api/v1/journal_review?${query}`, owner, { cache: "no-store" },
  )
  return data.journal_review
}
