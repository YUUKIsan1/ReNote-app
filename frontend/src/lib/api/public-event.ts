import { resolveConfiguredApiBaseUrl } from "@/lib/api/api-routing"
import type { PublicEvent } from "@/lib/api/event-registration"

// Only the anonymous projection is fetched here. Never forward cookies or auth.
export async function readPublicEvent(slug: string): Promise<PublicEvent | null> {
  if (!/^[A-Za-z0-9]{24}$/.test(slug)) return null
  const path = `/api/v1/events/${slug}`
  try {
    const response = await fetch(resolveConfiguredApiBaseUrl(path) + path, {
      cache: "no-store", redirect: "error",
    })
    if (response.status === 404) return null
    if (response.ok) return await response.json()
  } catch {
    // Fetch errors may include the full URL.
  }
  throw new Error("イベントを取得できませんでした")
}
