import type { PublicPost } from "@/types/public-post"
import { resolveConfiguredApiBaseUrl } from "@/lib/api/api-routing"

export async function fetchPublicPost(slug: string): Promise<PublicPost> {
  const path = "/api/v1/posts/" + encodeURIComponent(slug)
  const response = await fetch(resolveConfiguredApiBaseUrl(path) + path, {
    cache: "no-store",
  })

  if (!response.ok) {
    throw new Error(response.status === 404 ? "投稿が見つかりません" : "投稿を取得できませんでした")
  }

  return response.json() as Promise<PublicPost>
}
