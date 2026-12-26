"use client"

import { ActionLabel, RetryLabel } from "@/components/common/ActionFeedback"
import { useRouter } from "next/navigation"
import { useEffect, useState } from "react"
import { ApiException } from "@/lib/api/client"
import { fetchOpenChannels, joinOpenChannel } from "@/lib/api/channels"
import type { OpenChannel } from "@/types/channel"

export function ChannelOpenList() {
  const router = useRouter()
  const [channels, setChannels] = useState<OpenChannel[]>([])
  const [page, setPage] = useState(1)
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [joiningSlug, setJoiningSlug] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [joinError, setJoinError] = useState<string | null>(null)

  async function load(nextPage: number, append: boolean) {
    try {
      const result = await fetchOpenChannels(nextPage)
      setChannels((current) => append ? [...current, ...result.data] : result.data)
      setPage(result.meta.page)
      setTotal(result.meta.total)
      setError(null)
    } catch (fetchError) {
      console.error("[channels] failed to fetch open channels", fetchError)
      if (!append) setError("オープンなChannelを取得できませんでした")
      else setJoinError("続きを取得できませんでした")
    } finally {
      setLoading(false)
      setLoadingMore(false)
    }
  }

  useEffect(() => {
    let active = true
    fetchOpenChannels(1)
      .then((result) => {
        if (!active) return
        setChannels(result.data)
        setPage(result.meta.page)
        setTotal(result.meta.total)
        setError(null)
      })
      .catch((fetchError: unknown) => {
        console.error("[channels] failed to fetch open channels", fetchError)
        if (active) setError("オープンなChannelを取得できませんでした")
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [])

  async function join(channel: OpenChannel) {
    if (joiningSlug) return
    setJoiningSlug(channel.slug)
    setJoinError(null)
    try {
      const result = await joinOpenChannel(channel.slug)
      router.push(`/channels/${result.channel.slug}`)
    } catch (error) {
      console.error("[channels] failed to join open channel", error)
      if (error instanceof ApiException && error.status === 404) {
        setJoinError("このChannelは参加できなくなりました")
        setChannels((current) => current.filter((item) => item.slug !== channel.slug))
        setTotal((current) => Math.max(0, current - 1))
      } else {
        setJoinError("参加できませんでした")
      }
      setJoiningSlug(null)
    }
  }

  const hasMore = channels.length < total

  return (
    <section className="mt-8 pb-24 md:pb-0">
      <h2 className="text-sm font-semibold text-text-primary">オープンなChannel</h2>
      <p className="mt-1 text-xs leading-5 text-text-muted">
        ログインした人が一覧から見つけて参加できます。投稿は参加したあとで読めます。
      </p>

      {loading ? (
        <div className="mt-3 space-y-3" role="status" aria-busy="true">
          <span className="sr-only">オープンなChannelを読み込み中…</span>
          <div className="h-16 rounded-2xl bg-card motion-safe:animate-pulse" />
          <div className="h-16 rounded-2xl bg-card motion-safe:animate-pulse" />
        </div>
      ) : null}

      {error ? (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-status-failed/30 bg-status-failed/10 p-4 text-sm text-status-failed">
          <p>{error}</p>
          <button
            className="action-secondary"
            onClick={() => {
              setLoading(true)
              setError(null)
              void load(1, false)
            }}
            type="button"
          >
            <RetryLabel />
          </button>
        </div>
      ) : null}

      {!loading && !error && channels.length === 0 ? (
        <p className="mt-3 text-sm leading-6 text-text-muted">いま参加できるオープンなChannelはありません。</p>
      ) : null}

      {!loading && !error && channels.length > 0 ? (
        <ul className="mt-3 divide-y divide-border-default rounded-2xl bg-card">
          {channels.map((channel) => (
            <li className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center" key={channel.slug}>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold text-text-primary">{channel.name}</span>
                <span className="mt-1 block truncate text-xs text-text-muted">
                  {channel.description || `${channel.owner_name}・${channel.member_count}人`}
                </span>
              </span>
              <button
                aria-busy={joiningSlug === channel.slug}
                className="action-secondary w-full sm:w-auto sm:shrink-0"
                disabled={Boolean(joiningSlug)}
                onClick={() => void join(channel)}
                type="button"
              >
                <ActionLabel busy={joiningSlug === channel.slug} pendingText="参加中…">参加</ActionLabel>
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      {joinError ? (
        <p className="mt-3 text-xs text-status-failed" role="alert">{joinError}</p>
      ) : null}

      {hasMore && !loading && !error ? (
        <button
          className="action-secondary mt-3 w-full"
          disabled={loadingMore}
          onClick={() => {
            setLoadingMore(true)
            void load(page + 1, true)
          }}
          type="button"
        >
          <ActionLabel busy={loadingMore} pendingText="読み込み中…">さらに表示</ActionLabel>
        </button>
      ) : null}
    </section>
  )
}
