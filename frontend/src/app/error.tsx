"use client"

import { useEffect } from "react"
import { AlertTriangle } from "lucide-react"
import { ErrorReportLink } from "@/components/feedback/ErrorReportLink"

export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  useEffect(() => {
    console.error("[app] segment error", error)
  }, [error])

  return (
    <main className="mx-auto flex min-h-[60vh] w-full max-w-lg flex-col items-center justify-center px-6 py-16 text-center">
      <span className="grid h-12 w-12 place-items-center rounded-xl bg-status-failed/15 text-status-failed">
        <AlertTriangle aria-hidden className="h-6 w-6" />
      </span>
      <h1 className="mt-5 text-2xl font-semibold text-text-primary">表示に失敗しました</h1>
      <p className="mt-3 text-sm leading-6 text-text-secondary">
        一時的な問題の可能性があります。再試行するか、問題が続く場合は報告してください。
      </p>
      {error.digest && (
        <p className="mt-3 font-mono text-xs text-text-muted">digest: {error.digest}</p>
      )}
      <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
        <button
          className="inline-flex h-10 items-center justify-center rounded-md bg-brand px-4 text-sm font-semibold text-white transition-colors hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
          onClick={reset}
          type="button"
        >
          再試行する
        </button>
        <ErrorReportLink
          context={{
            message: error.message,
            digest: error.digest ?? null,
          }}
        />
      </div>
    </main>
  )
}
