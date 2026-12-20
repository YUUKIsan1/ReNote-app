"use client"

import { useEffect, useState } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import { Loader2 } from "lucide-react"
import { completeNotionOAuth } from "@/lib/api/notion-integration"

export function NotionOAuthCallbackClient() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const code = searchParams.get("code")
  const state = searchParams.get("state")
  const missingParams = !code || !state
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (missingParams || !code || !state) return

    completeNotionOAuth(code, state)
      .then(() => {
        router.replace("/settings/notion")
      })
      .catch((callbackError: unknown) => {
        console.error("[notion-oauth] callback failed", callbackError)
        setError("Notion OAuth 接続に失敗しました")
      })
  }, [code, missingParams, router, state])

  if (missingParams) {
    return (
      <main className="mx-auto flex min-h-[40vh] max-w-lg flex-col items-center justify-center px-6 text-center">
        <p className="text-sm font-semibold text-status-failed">OAuth パラメータが不足しています</p>
        <button
          className="mt-4 inline-flex h-9 items-center rounded-md border border-border-default px-3 text-xs font-semibold text-text-secondary transition-colors hover:bg-hover"
          onClick={() => router.replace("/settings/notion")}
          type="button"
        >
          Settings に戻る
        </button>
      </main>
    )
  }

  return (
    <main className="mx-auto flex min-h-[40vh] max-w-lg flex-col items-center justify-center px-6 text-center">
      {error ? (
        <>
          <p className="text-sm font-semibold text-status-failed">{error}</p>
          <button
            className="mt-4 inline-flex h-9 items-center rounded-md border border-border-default px-3 text-xs font-semibold text-text-secondary transition-colors hover:bg-hover"
            onClick={() => router.replace("/settings/notion")}
            type="button"
          >
            Settings に戻る
          </button>
        </>
      ) : (
        <div className="flex items-center gap-2 text-sm text-text-secondary">
          <Loader2 aria-hidden className="h-4 w-4 animate-spin" />
          Notion 接続を完了しています...
        </div>
      )}
    </main>
  )
}
