import { Suspense } from "react"
import { AdSenseProvider } from "@/components/ads/AdSenseProvider"
import { PublicPostsClient } from "@/components/profile/PublicPostsClient"

export default function PublicPostsPage() {
  return (
    <Suspense fallback={null}>
      <AdSenseProvider>
        <PublicPostsClient />
      </AdSenseProvider>
    </Suspense>
  )
}
