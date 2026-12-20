import { Suspense } from "react"
import { AdSenseProvider } from "@/components/ads/AdSenseProvider"
import { PublicPostClient } from "@/components/profile/PublicPostClient"

export default async function PublicPostPage({
  params,
}: {
  params: Promise<{ slug: string }>
}) {
  const { slug } = await params
  return (
    <Suspense fallback={null}>
      <AdSenseProvider>
        <PublicPostClient slug={slug} />
      </AdSenseProvider>
    </Suspense>
  )
}
