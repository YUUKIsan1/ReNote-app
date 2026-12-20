"use client"

import { useEffect } from "react"
import { SENTRY_SAFE_OPTIONS, isSentryConfigured } from "@/lib/observability/sentry-config"
import { scrubBreadcrumb, scrubEvent } from "@/lib/observability/sentry-scrub"

// NEXT_PUBLIC_SENTRY_DSN が空・未設定なら何もしない（SDK の読み込みも通信もしない）。
// DSN はビルド時に埋め込まれる公開値で、秘密ではない。
const DSN = process.env.NEXT_PUBLIC_SENTRY_DSN ?? ""

let started = false

export function SentryInit() {
  useEffect(() => {
    if (started || !isSentryConfigured(DSN)) return
    started = true
    void import("@sentry/browser")
      .then((Sentry) => {
        Sentry.init({
          dsn: DSN.trim(),
          ...SENTRY_SAFE_OPTIONS,
          environment: process.env.NEXT_PUBLIC_VERCEL_ENV ?? process.env.NODE_ENV,
          // Replay・トレース・プロファイルは入れない。既定の連携だけ（例外とパンくず）。
          integrations: (defaults) => defaults.filter((integration) => integration.name !== "BrowserSession"),
          beforeBreadcrumb: (crumb) => scrubBreadcrumb(crumb),
          beforeSend: (event) => scrubEvent(event),
        })
      })
      .catch(() => {
        started = false
      })
  }, [])
  return null
}
