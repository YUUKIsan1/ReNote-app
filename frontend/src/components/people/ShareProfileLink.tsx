"use client"

import { useEffect, useRef, useState } from "react"
import { Check, Copy, Link2 } from "lucide-react"

interface ShareProfileLinkProps {
  username?: string | null
  className?: string
  compact?: boolean
}

function buildProfilePath(username: string) {
  return `/u/${username}`
}

function buildProfileUrl(username: string) {
  if (typeof window === "undefined") return buildProfilePath(username)
  return `${window.location.origin}${buildProfilePath(username)}`
}

export function ShareProfileLink({ username, className, compact = false }: ShareProfileLinkProps) {
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const resetTimer = useRef<number | null>(null)
  const displayUrl = username ? buildProfilePath(username) : ""

  useEffect(() => {
    return () => {
      if (resetTimer.current) window.clearTimeout(resetTimer.current)
    }
  }, [])

  if (!username) return null

  async function copyLink() {
    setError(null)
    const url = buildProfileUrl(username!)
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
      if (resetTimer.current) window.clearTimeout(resetTimer.current)
      resetTimer.current = window.setTimeout(() => setCopied(false), 2000)
    } catch {
      setError("コピーできませんでした。リンクを手動で選択してください。")
    }
  }

  return (
    <div className={className}>
      {!compact && (
        <div className="mb-2">
          <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-text-muted">
            プロフィールを共有
          </p>
          <p className="mt-1 text-xs leading-5 text-text-muted">
            公開プロフィールを共有すると、相手はそこからフォローできます。
          </p>
        </div>
      )}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <code className="min-w-0 flex-1 truncate rounded-lg border border-border-default bg-primary px-3 py-2 font-mono text-xs text-text-secondary">
          {displayUrl}
        </code>
        <button
          className="inline-flex h-9 shrink-0 items-center justify-center gap-2 rounded-lg border border-border-default px-3 text-sm font-medium text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
          onClick={() => {
            void copyLink()
          }}
          type="button"
        >
          {copied ? <Check className="h-4 w-4 text-status-approved" /> : <Copy className="h-4 w-4" />}
          {copied ? "コピー済み" : "リンクをコピー"}
        </button>
      </div>
      {error && <p className="mt-2 text-xs text-status-failed">{error}</p>}
      {compact && (
        <p className="mt-2 inline-flex items-center gap-1.5 text-xs text-text-muted">
          <Link2 className="h-3.5 w-3.5" />
          プロフィールを共有してフォローしてもらう
        </p>
      )}
    </div>
  )
}
