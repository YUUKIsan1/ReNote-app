import { Suspense } from "react"
import { MePageClient } from "@/components/me/MePageClient"

export default function MePage() {
  return (
    <Suspense fallback={null}>
      <MePageClient />
    </Suspense>
  )
}
