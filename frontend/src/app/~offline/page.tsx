import type { Metadata } from "next"
import { ReNoteMark } from "@/components/layout/ReNoteMark"
import { OfflineRetryButton } from "./OfflineRetryButton"
import { OFFLINE_BANNER_TEXT } from "@/lib/pwa/outbox-status"

export const dynamic = "force-static"

export const metadata: Metadata = {
  title: "オフライン | ReNote",
  robots: { index: false },
}

export default function OfflinePage() {
  return (
    <div className="grid min-h-dvh place-items-center bg-primary px-6 text-text-primary">
      <div className="flex flex-col items-center gap-4">
        <ReNoteMark className="h-12 w-12" />
        <p className="text-sm font-semibold">オフラインです</p>
        <p className="max-w-xs text-center text-xs leading-5 text-text-secondary">{OFFLINE_BANNER_TEXT}</p>
        <OfflineRetryButton />
      </div>
    </div>
  )
}
