"use client"

import { useEffect } from "react"
import { AlertTriangle, ExternalLink } from "lucide-react"
import { buildErrorReportUrl, isErrorReportEnabled } from "@/lib/error-report"

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  useEffect(() => {
    console.error("[app] global error", error)
  }, [error])

  const reportHref = isErrorReportEnabled()
    ? buildErrorReportUrl({
        message: error.message,
        digest: error.digest ?? null,
        path: typeof window !== "undefined" ? window.location.href : null,
      })
    : null

  return (
    <html lang="ja">
      <body className="min-h-screen bg-[#0B0B0F] text-[#EDEDF0] antialiased">
        <main className="mx-auto flex min-h-screen w-full max-w-lg flex-col items-center justify-center px-6 py-16 text-center">
          <span className="grid h-12 w-12 place-items-center rounded-xl bg-[rgba(239,68,68,0.15)] text-[#ef4444]">
            <AlertTriangle aria-hidden className="h-6 w-6" />
          </span>
          <h1 className="mt-5 text-2xl font-semibold">重大なエラーが発生しました</h1>
          <p className="mt-3 text-sm leading-6 text-[#A2A2AE]">
            アプリを再読み込みするか、問題が続く場合は報告してください。
          </p>
          {error.digest && (
            <p className="mt-3 font-mono text-xs text-[#A2A2AE]">digest: {error.digest}</p>
          )}
          <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
            <button
              className="inline-flex h-10 items-center justify-center rounded-md bg-[#5E6AD2] px-4 text-sm font-semibold text-white transition-colors hover:bg-[#4F5ABF]"
              onClick={reset}
              type="button"
            >
              再試行する
            </button>
            {reportHref && (
              <a
                className="inline-flex h-10 items-center justify-center gap-2 rounded-md border border-[#26262F] px-4 text-sm font-semibold text-[#A2A2AE] transition-colors hover:bg-[#16161C] hover:text-[#EDEDF0]"
                href={reportHref}
                rel="noreferrer"
                target="_blank"
              >
                問題を報告する
                <ExternalLink aria-hidden className="h-4 w-4" />
              </a>
            )}
          </div>
        </main>
      </body>
    </html>
  )
}
