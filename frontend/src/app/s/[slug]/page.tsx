import type { Metadata } from "next"
import { notFound } from "next/navigation"
import { PublicReviewPage } from "@/components/documents/review/PublicReviewPage"
import { readPublicReviewShare } from "@/lib/api/public-review-share"

export const metadata: Metadata = {
  title: "ドキュメントの確認 | ReNote",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
}
export default async function SharePage({
  params,
}: {
  params: Promise<{ slug: string }>
}) {
  const { slug } = await params
  const review = await readPublicReviewShare(slug)
  if (!review) notFound()
  return <PublicReviewPage key={slug} review={review} slug={slug} />
}
