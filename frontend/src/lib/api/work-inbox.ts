import { apiFetch } from "@/lib/api/client"
import type { GlobalWorkInbox } from "@/types/project"

export async function fetchGlobalWorkInbox(): Promise<GlobalWorkInbox> {
  return apiFetch<GlobalWorkInbox>("/api/v1/inbox", {
    cache: "no-store",
  })
}
