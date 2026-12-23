"use client"

import { useState } from "react"
import { ChevronRight, Link2 } from "lucide-react"
import { createChannelInvite } from "@/lib/api/channels"
import { channelInvitePath } from "@/lib/channels/invite"
import { channelVisibility } from "@/lib/channels/visibility"
import type { ChannelVisibility } from "@/types/channel"

export function ChannelInviteShareRow({
  slug,
  visibility,
}: {
  slug: string
  visibility?: ChannelVisibility
}) {
  const open = channelVisibility(visibility) === "open"
  const [message, setMessage] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  async function copyInviteLink() {
    if (saving) return
    setSaving(true)
    setMessage(null)
    try {
      const invite = await createChannelInvite(slug)
      const url = `${window.location.origin}${channelInvitePath(invite.token)}`
      try {
        await navigator.clipboard.writeText(url)
        setMessage("招待リンクをコピーしました")
      } catch {
        setMessage(url)
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "招待リンクを作成できませんでした")
    } finally {
      setSaving(false)
    }
  }

  return (
    <div>
      <button
        className="mt-3 flex w-full items-center gap-3 rounded-2xl bg-card px-4 py-4 text-left transition-colors hover:bg-hover"
        disabled={saving}
        onClick={() => void copyInviteLink()}
        type="button"
      >
        <Link2 aria-hidden className="h-4 w-4 shrink-0 text-text-muted" />
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-semibold text-text-primary">
            {saving ? "リンクを用意しています…" : "招待リンクを共有"}
          </span>
          <span className="mt-1 block text-xs leading-5 text-text-muted">
            {open
              ? "招待リンクでも参加できます。オープンなChannelは一覧からも見つけられます。"
              : "同じ目標の人だけにリンクを渡します。"}
          </span>
        </span>
        <ChevronRight aria-hidden className="h-4 w-4 shrink-0 text-text-muted" />
      </button>
      {message ? <p className="mt-2 px-1 text-xs text-text-secondary">{message}</p> : null}
    </div>
  )
}
