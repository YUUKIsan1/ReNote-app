import { apiFetch } from "@/lib/api/client"
import type { FocusSession, FocusState } from "@/types/focus"

export async function fetchFocusState(
  channelSlug?: string,
  options?: { includeSummary?: boolean },
): Promise<FocusState> {
  const params = new URLSearchParams()
  if (channelSlug) params.set("channel_slug", channelSlug)
  if (options?.includeSummary === false) params.set("include_summary", "false")
  const query = params.size > 0 ? `?${params.toString()}` : ""
  return apiFetch<FocusState>(`/api/v1/focus_sessions${query}`, { cache: "no-store" })
}

export async function startFocusSession(input: {
  planned_seconds: number
  channel_id?: number
  intention?: string
  task_id?: string
}): Promise<FocusSession> {
  const response = await apiFetch<{ data: FocusSession }>("/api/v1/focus_sessions", {
    method: "POST",
    body: JSON.stringify(input),
  })
  return response.data
}

export async function pauseFocusSession(id: string): Promise<FocusSession> {
  return updateFocusSession(id, "pause")
}

export async function resumeFocusSession(id: string): Promise<FocusSession> {
  return updateFocusSession(id, "resume")
}

export async function completeFocusSession(id: string, completionNote?: string): Promise<FocusSession> {
  return updateFocusSession(id, "complete", completionNote)
}

async function updateFocusSession(
  id: string,
  action: "pause" | "resume" | "complete",
  completionNote?: string,
): Promise<FocusSession> {
  const response = await apiFetch<{ data: FocusSession }>(`/api/v1/focus_sessions/${id}/${action}`, {
    method: "PATCH",
    body: completionNote === undefined ? undefined : JSON.stringify({ completion_note: completionNote }),
  })
  return response.data
}
