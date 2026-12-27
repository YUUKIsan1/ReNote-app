import { resolveConfiguredApiBaseUrl } from "@/lib/api/api-routing"
import type { PublicReview } from "./document-review"

// Server-side anonymous projection only. Never forward cookies or credentials.
export async function readPublicReviewShare(
  slug: string,
): Promise<PublicReview | null> {
  if (!/^[A-Za-z0-9]{24}$/.test(slug)) return null
  const path = `/api/v1/public/shares/${slug}`
  try {
    const response = await fetch(resolveConfiguredApiBaseUrl(path) + path, {
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
    })
    if (response.status === 404) return null
    if (response.ok) return await response.json()
  } catch {
    /* Upstream errors may contain a private URL. */
  }
  throw new Error("確認用ドキュメントを取得できませんでした")
}
