"use client"

import { useEffect } from "react"
import { OutboxStatusBar } from "@/components/common/OutboxStatusBar"
import { flushUserOutbox } from "@/lib/pwa/outbox-sync"

export function OfflineScreen() {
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
