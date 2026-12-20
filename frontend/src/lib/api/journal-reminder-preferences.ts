import { apiFetch } from "@/lib/api/client"

export type JournalReminderPreference = {
  enabled: boolean
  time: string
}

export async function fetchJournalReminderPreference(): Promise<JournalReminderPreference> {
  const data = await apiFetch<{ reminder: JournalReminderPreference }>("/api/v1/journal_reminder_preference", {
    cache: "no-store",
  })
  return data.reminder
}

export async function updateJournalReminderPreference(
  reminder: JournalReminderPreference,
): Promise<JournalReminderPreference> {
  const data = await apiFetch<{ reminder: JournalReminderPreference }>("/api/v1/journal_reminder_preference", {
    method: "PATCH",
    body: JSON.stringify({ reminder }),
  })
  return data.reminder
}
