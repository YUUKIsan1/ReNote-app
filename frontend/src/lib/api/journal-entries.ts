import { apiFetch } from "@/lib/api/client"

export type JournalMode = "focus" | "inner"

export type JournalEntry = {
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
  const data = await apiFetch<{ journal_entry: JournalEntry }>("/api/v1/journal_entries", {
    method: "POST",
    body: JSON.stringify({ journal_entry: input }),
  })

  return data.journal_entry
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
