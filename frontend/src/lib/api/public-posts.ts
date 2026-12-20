import type { PublicPostsPage } from "@/types/public-posts"
import { apiFetch } from "@/lib/api/client"
import { resolveConfiguredApiBaseUrl } from "@/lib/api/api-routing"

export type PublicPostsScope = "" | "following"

export async function fetchPublicPosts(
  page = 1,
  query = "",
  postFormat: "" | "article" | "slide" = "",
  scope: PublicPostsScope = "",
): Promise<PublicPostsPage> {
  const searchParams = new URLSearchParams({ page: String(page), per_page: "24" })
  const normalized = query.trim()
  if (normalized) searchParams.set("q", normalized)
  if (postFormat) searchParams.set("post_format", postFormat)
  if (scope) searchParams.set("scope", scope)

  const path = `/api/v1/posts?${searchParams.toString()}`

  // Following feed requires the signed-in viewer; guests keep the public unauthenticated fetch.
  if (scope === "following" && typeof window !== "undefined") {
    return apiFetch<PublicPostsPage>(path, { cache: "no-store" })
  }

  const response = await fetch(resolveConfiguredApiBaseUrl(path) + path, {
    cache: "no-store",
  })

  if (!response.ok) {
    throw new Error("公開投稿を取得できませんでした")
  }

  return response.json() as Promise<PublicPostsPage>
}
