"use client"

import { RetryLabel } from "@/components/common/ActionFeedback"
import Link from "next/link"
import { useEffect, useMemo, useState } from "react"
import { ChevronRight, Plus, Timer } from "lucide-react"
import { ChannelEmptyState } from "@/components/channels/ChannelEmptyState"
import { ChannelJoinInviteRow } from "@/components/channels/ChannelJoinInviteRow"
import { ChannelOpenList } from "@/components/channels/ChannelOpenList"
import { channelListScreen, featuredHomeChannel, homeListChannels } from "@/lib/channels/home-view"
import { fetchChannels } from "@/lib/api/channels"
import { fetchFocusState } from "@/lib/api/focus"
import type { Channel } from "@/types/channel"

export function ChannelListClient() {
  const [channels, setChannels] = useState<Channel[]>([])
  const [focusingCount, setFocusingCount] = useState<number | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const featured = useMemo(() => featuredHomeChannel(channels), [channels])
  const joined = useMemo(() => homeListChannels(channels, featured), [channels, featured])
  const screen = channelListScreen({
    channelCount: channels.length,
    error,
    loading,
  })

  function load() {
    setLoading(true)
    setError(null)
    fetchChannels()
      .then((data) => {
        setChannels(data)
        setError(null)
      })
      .catch((fetchError: unknown) => {
        console.error("[channels] failed to fetch channels", fetchError)
        setError("チャンネルを取得できませんでした")
      })
      .finally(() => {
        setLoading(false)
      })
  }

  useEffect(() => {
    let active = true
    fetchChannels()
      .then((data) => {
        if (!active) return
        setChannels(data)
        setError(null)
      })
      .catch((fetchError: unknown) => {
        console.error("[channels] failed to fetch channels", fetchError)
        if (active) setError("チャンネルを取得できませんでした")
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    if (!featured) return

    let active = true
    fetchFocusState(featured.slug, { includeSummary: false })
      .then((state) => {
        if (active) setFocusingCount(state.active_members.length)
      })
      .catch((focusError: unknown) => {
        console.warn("[channels] failed to load home presence", focusError)
      })

    return () => {
      active = false
    }
  }, [featured])

  return (
    <main className="mx-auto flex w-full max-w-[720px] flex-col px-5 py-6 pb-28 md:px-8 md:pb-6">
      <header className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold text-text-primary">Channel</h1>
          <p className="mt-2 text-sm leading-6 text-text-muted">同じ目標の仲間と、今日の一歩に集中する</p>
        </div>
        <Link
          className="action-primary shrink-0"
          href="/channels/new"
        >
          <Plus className="h-4 w-4" />
          作る
        </Link>
      </header>

      {error && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-status-failed/30 bg-status-failed/10 p-4 text-sm text-status-failed">
          <p>{error}</p>
          <button className="action-secondary" onClick={load} type="button">
            <RetryLabel />
          </button>
        </div>
      )}

      {screen === "loading" ? (
        <div className="mt-6 space-y-3" role="status" aria-busy="true">
          <span className="sr-only">チャンネルを読み込み中…</span>
          <div className="h-40 rounded-2xl bg-card motion-safe:animate-pulse" />
          <div className="h-16 rounded-2xl bg-card motion-safe:animate-pulse" />
          <div className="h-16 rounded-2xl bg-card motion-safe:animate-pulse" />
        </div>
      ) : null}

      {screen === "empty" ? (
        <div className="mt-6">
          <ChannelEmptyState />
          <ChannelJoinInviteRow />
          <ChannelOpenList />
        </div>
      ) : null}

      {screen === "list" && featured ? (
        <div className="mt-6 space-y-8">
          <section>
            <h2 className="text-sm font-semibold text-text-primary">いま取り組む</h2>
            <article className="mt-3 rounded-2xl bg-card px-4 py-4">
              <Link className="block" href={`/channels/${featured.slug}`}>
                <div className="flex items-start gap-2">
                  {focusingCount && focusingCount > 0 ? (
                    <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-brand" />
                  ) : null}
                  <div className="min-w-0">
                    <h3 className="text-base font-semibold text-text-primary">{featured.name}</h3>
                    <p className="mt-2 text-xs text-text-muted">
                      {featured.member_count}人
                      {focusingCount && focusingCount > 0 ? `・いま${focusingCount}人が集中中` : null}
                    </p>
                    <p className="mt-3 text-sm leading-6 text-text-secondary">
                      {featured.description
                        ? `「${featured.description}」を、いま始める。`
                        : "今日の宣言を決めたら、すぐに集中を始められます。"}
                    </p>
                  </div>
                </div>
              </Link>
              <Link
                className="action-primary mt-4 w-full"
                href={`/channels/${featured.slug}/focus`}
              >
                <Timer aria-hidden className="h-4 w-4" />
                集中を始める
              </Link>
            </article>
          </section>

          <section>
            <h2 className="text-sm font-semibold text-text-primary">参加中のChannel</h2>
            {joined.length === 0 ? (
              <p className="mt-3 text-sm leading-6 text-text-muted">ほかに参加中のChannelはまだありません。</p>
            ) : (
              <ul className="mt-3 divide-y divide-border-default rounded-2xl bg-card">
                {joined.map((channel) => (
                  <li key={channel.id}>
                    <Link className="flex items-center gap-3 px-4 py-4" href={`/channels/${channel.slug}`}>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-semibold text-text-primary">{channel.name}</span>
                        <span className="mt-1 block truncate text-xs text-text-muted">
                          {channel.description || `${channel.member_count}人が参加中`}
                        </span>
                      </span>
                      <ChevronRight aria-hidden className="h-4 w-4 shrink-0 text-text-muted" />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
            <ChannelJoinInviteRow />
          </section>
          <ChannelOpenList />
        </div>
      ) : null}
    </main>
  )
}
