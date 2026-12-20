"use client"

import { Check, Copy, Share2 } from "lucide-react"
import { useEffect, useRef, useState, useSyncExternalStore } from "react"

function buildAppUrl() {
  if (typeof window === "undefined") return "/"
  return window.location.origin
}

function subscribeToBrowserCapability() {
  return () => {}
}

function supportsNativeShare() {
  return typeof navigator !== "undefined" && typeof navigator.share === "function"
}

export function ShareAppLink() {
  const appUrl = useSyncExternalStore(subscribeToBrowserCapability, buildAppUrl, () => "/")
  const canShare = useSyncExternalStore(subscribeToBrowserCapability, supportsNativeShare, () => false)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const resetTimer = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (resetTimer.current) window.clearTimeout(resetTimer.current)
    }
  }, [])

  function markCopied() {
    setCopied(true)
    if (resetTimer.current) window.clearTimeout(resetTimer.current)
    resetTimer.current = window.setTimeout(() => setCopied(false), 2000)
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(buildAppUrl())
      markCopied()
    } catch {
      setError("コピーできませんでした。リンクを手動で選択してください。")
    }
  }

  async function shareApp() {
    setError(null)
    const url = buildAppUrl()

    if (typeof navigator.share === "function") {
      try {
        await navigator.share({
          title: "ReNote",
          text: "ReNoteで、日々の記録と集中を続けよう。",
          url,
        })
        return
      } catch (shareError) {
        if (shareError instanceof DOMException && shareError.name === "AbortError") return
      }
    }

    await copyLink()
  }

  return (
    <section className="mt-4 rounded-2xl border border-border-default bg-card p-5 sm:p-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-text-muted">
            SHARE RENOTE
          </p>
          <h2 className="mt-1 text-base font-semibold text-text-primary">友達をアプリに招待しよう</h2>
          <p className="mt-1 text-sm leading-6 text-text-secondary">
            ReNoteを一緒に使いたい友達へ、アプリの入口を共有できます。
          </p>
        </div>
        <button
          className="inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-lg bg-brand px-4 text-sm font-semibold text-brand-foreground transition-colors hover:bg-brand-hover"
          onClick={() => {
            void shareApp()
          }}
          type="button"
        >
          {copied ? <Check className="h-4 w-4" /> : canShare ? <Share2 className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
          {copied ? "コピー済み" : "アプリ共有リンクを作成"}
        </button>
      </div>
      <code className="mt-4 block truncate rounded-lg border border-border-default bg-primary px-3 py-2 font-mono text-xs text-text-secondary">
        {appUrl}
      </code>
      {error && <p className="mt-2 text-xs text-status-failed">{error}</p>}
    </section>
  )
}
