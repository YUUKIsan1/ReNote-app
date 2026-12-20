import type { PublicProfile } from "@/types/public-profile"
import { resolveConfiguredApiBaseUrl } from "@/lib/api/api-routing"

export async function fetchPublicProfile(username: string): Promise<PublicProfile> {
  const path = "/api/v1/profiles/" + encodeURIComponent(username)
  const response = await fetch(resolveConfiguredApiBaseUrl(path) + path, { cache: "no-store" })

  if (!response.ok) {
    throw new Error(response.status === 404 ? "プロフィールが見つかりません" : "プロフィールを取得できませんでした")
  }

  return response.json() as Promise<PublicProfile>
}
