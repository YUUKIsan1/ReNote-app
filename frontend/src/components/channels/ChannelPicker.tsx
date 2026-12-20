"use client"

import Link from "next/link"
import { useEffect, useMemo, useState } from "react"
import { Hash, Plus } from "lucide-react"
import { fetchChannels } from "@/lib/api/channels"
import { ChannelBadge } from "@/components/channels/ChannelBadge"
import type { Channel } from "@/types/channel"

export function ChannelPicker({
  allowCreate = true,
  selectedIds,
  onChange,
}: {
  allowCreate?: boolean
  selectedIds: number[]
  onChange: (ids: number[]) => void
}) {
  const [channels, setChannels] = useState<Channel[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const selectedChannels = useMemo(
    () => channels.filter((channel) => selectedIds.includes(channel.id)),
    [channels, selectedIds],
  )

  useEffect(() => {
    let active = true
    fetchChannels()
      .then((data) => {
        if (!active) return
        setChannels(data)
      })
      .catch((fetchError: unknown) => {
        console.warn("[channels] failed to fetch channels", fetchError)
        if (active) setError("チャンネルを取得できませんでした")
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => {
      active = false
    }
  }, [])

  function toggle(id: number) {
    if (selectedIds.includes(id)) {
      onChange(selectedIds.filter((selectedId) => selectedId !== id))
    } else {
      onChange([...selectedIds, id])
    }
  }

  return (
    <div className="rounded-lg border border-border-default bg-primary p-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-xs font-semibold text-text-primary">チャンネル</p>
          <p className="mt-1 text-xs text-text-muted">あとで探したい文脈にメモを紐づけます</p>
        </div>
        {allowCreate && (
          <Link
            href="/channels/new"
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border-default px-3 text-xs font-medium text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
          >
            <Plus className="h-3.5 w-3.5" />
            新規
          </Link>
        )}
      </div>

      {selectedChannels.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-2">
          {selectedChannels.map((channel) => (
            <ChannelBadge
              channel={channel}
              key={channel.id}
              onRemove={() => toggle(channel.id)}
              size="sm"
            />
          ))}
        </div>
      )}

      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        {loading ? (
          <p className="col-span-full text-xs text-text-muted">読み込み中...</p>
        ) : error ? (
          <p className="col-span-full text-xs text-status-failed">{error}</p>
        ) : channels.length === 0 ? (
          <div className="col-span-full flex flex-col items-start gap-3 rounded-md border border-border-default bg-card p-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-xs text-text-muted">
              まだチャンネルがありません。
            </p>
            {allowCreate && (
              <Link
                href="/channels/new"
                className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border-default px-3 text-xs font-medium text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
              >
                <Plus className="h-3.5 w-3.5" />
                追加
              </Link>
            )}
          </div>
        ) : (
          channels.map((channel) => {
            const active = selectedIds.includes(channel.id)
            return (
              <button
                aria-pressed={active}
                className={`flex h-9 items-center gap-2 rounded-md border px-2.5 text-left text-xs transition-colors ${
                  active
                    ? "border-brand/35 bg-brand-muted text-text-primary"
                    : "border-border-default bg-card text-text-secondary hover:bg-hover hover:text-text-primary"
                }`}
                key={channel.id}
                onClick={() => toggle(channel.id)}
                type="button"
              >
                <Hash className={`h-3.5 w-3.5 ${active ? "text-brand" : "text-text-muted"}`} />
                <span className="min-w-0 flex-1 truncate">{channel.name}</span>
                <span className="text-[10px] text-text-muted">{channel.memo_count}</span>
              </button>
            )
          })
        )}
      </div>
    </div>
  )
}
