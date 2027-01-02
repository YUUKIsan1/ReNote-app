"use client"

import { useEffect } from "react"
import { usePathname } from "next/navigation"
import { useIsOffline } from "@/lib/pwa/online-status"
import { OutboxStatusBar } from "@/components/common/OutboxStatusBar"
import { flushUserOutbox } from "@/lib/pwa/outbox-sync"

export function OfflineScreen() {
  const pathname = usePathname()
  // The public review reader is outside the private app lock. Never mount
  // account-specific outbox readers or replay listeners on this surface.
  if (!pathname || pathname.startsWith("/s/")) return <ConnectionStatus />
  return <OutboxSync />
}

function ConnectionStatus() {
  const offline = useIsOffline()
  if (!offline) return null
  return (
    <div role="status" className="pointer-events-none fixed inset-x-0 top-0 z-[200] bg-surface pt-[env(safe-area-inset-top)] text-text-secondary shadow-md print:hidden">
      <p className="px-4 py-2 text-center text-xs">オフラインです</p>
    </div>
  )
}

function OutboxSync() {
  useEffect(() => {
    const flush = () => {
      if (document.visibilityState === "visible") void flushUserOutbox()
    }

    const onSwMessage = (event: MessageEvent) => {
      if (event.data?.type === "RENOTE_OUTBOX_FLUSH") void flushUserOutbox()
    }

    window.addEventListener("online", flush)
    document.addEventListener("visibilitychange", flush)
    navigator.serviceWorker?.addEventListener("message", onSwMessage)

    return () => {
      window.removeEventListener("online", flush)
      document.removeEventListener("visibilitychange", flush)
      navigator.serviceWorker?.removeEventListener("message", onSwMessage)
    }
  }, [])

  // 帯と送信待ちの一覧は OutboxStatusBar に移した。AppShell があるページでは
  // ヘッダーの下（inline）に出し、ここでは AppShell がないページの分だけを出す。
  return <OutboxStatusBar placement="fixed" />
}
