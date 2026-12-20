import { Suspense } from "react"
import { ChannelDetailClient } from "@/components/channels/ChannelDetailClient"

export default function ChannelDetailPage() {
  return (
    <Suspense fallback={null}>
      <ChannelDetailClient />
    </Suspense>
  )
}
