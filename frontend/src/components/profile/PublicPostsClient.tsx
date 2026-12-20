"use client"

import Link from "next/link"
import {
  FileText,
  LoaderCircle,
  Presentation,
} from "lucide-react"
import { useEffect, useState } from "react"
import { useSearchParams } from "next/navigation"
import { AdSlot } from "@/components/ads/AdSlot"
import { deleteDocument } from "@/lib/api/documents"
import { fetchMeProfile } from "@/lib/api/me"
import { fetchPublicPosts, type PublicPostsScope } from "@/lib/api/public-posts"
import { useGuestGate } from "@/lib/auth/guest-gate"
import { useConfirmDialog } from "@/components/common/ConfirmDialogProvider"
import { canDeletePublicPost } from "@/lib/posts/can-delete-post"
import type { PublicPostCard } from "@/types/public-posts"
import { PublicLegalLinks } from "@/components/legal/PublicLegalFooter"
import { PostsWorkspaceHeader } from "@/components/posts/PostsWorkspaceHeader"
import { PublicPostFeedCard } from "@/components/posts/PublicPostFeedCard"

type TimelineFormat = "" | "article" | "slide"

const formatFilters: Array<{ value: TimelineFormat; label: string }> = [
  { value: "", label: "すべて" },
  { value: "article", label: "テキスト" },
  { value: "slide", label: "スライド" },
]

function postsHref(postFormat: TimelineFormat, scope: PublicPostsScope = "") {
  const params = new URLSearchParams()
  if (postFormat) params.set("post_format", postFormat)
  if (scope) params.set("scope", scope)
  const serialized = params.toString()
  return serialized ? `/posts?${serialized}` : "/posts"
}

export function PublicPostsClient() {
  const searchParams = useSearchParams()
  const { isGuest } = useGuestGate()
  const rawFormat = searchParams.get("post_format")
  const appliedFormat: TimelineFormat =
    rawFormat === "article" || rawFormat === "slide" ? rawFormat : ""
  const appliedScope: PublicPostsScope =
    searchParams.get("scope") === "following" ? "following" : ""
  const homeHref = isGuest ? "/" : "/dashboard"

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-6 sm:px-6 sm:py-8">
      <PostsWorkspaceHeader view="feed" />

      {!isGuest && (
        <nav aria-label="タイムラインの範囲" className="mt-4 flex gap-1 rounded-md border border-border-default bg-card p-0.5 sm:w-fit">
          {[
            { value: "" as PublicPostsScope, label: "すべて" },
            { value: "following" as PublicPostsScope, label: "フォロー中" },
          ].map((tab) => {
            const active = appliedScope === tab.value
            return (
              <Link
                aria-current={active ? "page" : undefined}
                className={`rounded px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                  active
                    ? "bg-brand-muted text-brand"
                    : "text-text-muted hover:bg-hover hover:text-text-primary"
                }`}
                href={postsHref(appliedFormat, tab.value)}
                key={tab.value || "all"}
              >
                {tab.label}
              </Link>
            )
          })}
        </nav>
      )}

      <div className="mt-4 flex justify-end">
        <nav aria-label="投稿形式" className="flex shrink-0 gap-1 rounded-md border border-border-default bg-card p-0.5">
          {formatFilters.map((filter) => {
            const active = appliedFormat === filter.value
            return (
              <Link
                aria-current={active ? "page" : undefined}
                className={`rounded px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                  active
                    ? "bg-brand-muted text-brand"
                    : "text-text-muted hover:bg-hover hover:text-text-primary"
                }`}
                href={postsHref(filter.value, appliedScope)}
                key={filter.value || "all"}
              >
                {filter.label}
              </Link>
            )
          })}
        </nav>
      </div>

      <PublicPostsResults
        appliedFormat={appliedFormat}
        appliedScope={appliedScope}
        homeHref={homeHref}
        isGuest={isGuest}
        key={`${appliedFormat}:${appliedScope}`}
      />

      <footer className="mt-10 border-t border-border-default pt-4 text-center text-[11px] text-text-muted">
        <p>ReNoteで公開</p>
        <div className="mt-3">
          <PublicLegalLinks />
        </div>
      </footer>
    </div>
  )
}

function PublicPostsResults({
  appliedFormat,
  appliedScope,
  homeHref,
  isGuest,
}: {
  appliedFormat: TimelineFormat
  appliedScope: PublicPostsScope
  homeHref: string
  isGuest: boolean
}) {
  const [posts, setPosts] = useState<PublicPostCard[]>([])
  const [page, setPage] = useState(1)
  const [total, setTotal] = useState(0)
  const [hasMore, setHasMore] = useState(false)
  const [isLoading, setIsLoading] = useState(true)
  const [isLoadingMore, setIsLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null)
  const [viewerUsername, setViewerUsername] = useState<string | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const confirmDelete = useConfirmDialog()
  const homeLabel = isGuest ? "ReNoteへ戻る" : "ホームへ戻る"

  useEffect(() => {
    if (isGuest) return
    let active = true
    fetchMeProfile()
      .then((user) => {
        if (active) setViewerUsername(user.username ?? null)
      })
      .catch(() => {
        if (active) setViewerUsername(null)
      })
    return () => {
      active = false
    }
  }, [isGuest])

  async function handleDelete(post: PublicPostCard) {
    const confirmed = await confirmDelete({
      title: "公開済みの投稿を削除しますか？",
      description: "公開ページも削除され、URLから読めなくなります。",
    })
    if (!confirmed) return

    setDeletingId(post.id)
    try {
      await deleteDocument(post.id)
      setPosts((current) => current.filter((item) => item.id !== post.id))
      setTotal((current) => Math.max(0, current - 1))
    } catch (deleteError) {
      console.error("[posts] failed to delete published post", deleteError)
      setLoadMoreError("投稿を削除できませんでした")
    } finally {
      setDeletingId(null)
    }
  }

  useEffect(() => {
    let active = true

    fetchPublicPosts(1, "", appliedFormat, appliedScope)
      .then((data) => {
        if (!active) return
        setPosts(data.posts)
        setPage(data.meta.page)
        setTotal(data.meta.total)
        setHasMore(data.meta.has_more)
        setError(null)
      })
      .catch((reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : "公開投稿を取得できませんでした")
      })
      .finally(() => {
        if (active) setIsLoading(false)
      })

    return () => {
      active = false
    }
  }, [appliedFormat, appliedScope])

  async function loadMore() {
    if (isLoadingMore || !hasMore) return

    setLoadMoreError(null)
    setIsLoadingMore(true)
    try {
      const data = await fetchPublicPosts(page + 1, "", appliedFormat, appliedScope)
      setPosts((current) => [...current, ...data.posts])
      setPage(data.meta.page)
      setHasMore(data.meta.has_more)
    } catch (reason) {
      setLoadMoreError(reason instanceof Error ? reason.message : "さらに投稿を取得できませんでした")
    } finally {
      setIsLoadingMore(false)
    }
  }

  if (isLoading) {
    return (
      <div className="flex min-h-40 items-center justify-center text-sm text-text-muted">
        <LoaderCircle className="mr-2 h-4 w-4 animate-spin" />
        公開投稿を読み込み中...
      </div>
    )
  }

  if (error) {
    return (
      <div className="mt-6 rounded-lg border border-border-default bg-card p-6 text-center">
        <p className="text-sm text-text-secondary">{error}</p>
        <Link className="mt-3 inline-flex text-sm font-medium text-brand hover:text-brand-hover" href={homeHref}>
          {homeLabel}
        </Link>
      </div>
    )
  }

  if (posts.length === 0) {
    const followingEmpty = appliedScope === "following" && !isGuest
    return (
      <section className="mt-6 rounded-lg border border-dashed border-border-default bg-card px-4 py-10 text-center">
        {appliedFormat === "slide" ? (
          <Presentation className="mx-auto h-5 w-5 text-text-muted" />
        ) : (
          <FileText className="mx-auto h-5 w-5 text-text-muted" />
        )}
        <h2 className="mt-3 text-sm font-semibold text-text-primary">
          {followingEmpty ? "フォロー中の公開投稿はまだありません" : "まだ投稿されていません"}
        </h2>
        <p className="mx-auto mt-1.5 max-w-sm text-xs leading-5 text-text-muted">
          {followingEmpty
            ? "People からユーザーをフォローすると、その人の公開投稿がここに表示されます。"
            : "投稿を作成し、公開するとここに表示されます。"}
        </p>
      </section>
    )
  }

  return (
    <>
      <div className="mt-4 text-[11px] text-text-muted">{total}件</div>
      <section
        aria-label="公開タイムライン"
        className="mt-2 overflow-hidden rounded-xl border border-border-default bg-card divide-y divide-border-default"
      >
        {posts.map((post) => (
          <PublicPostFeedCard
            deleting={deletingId === post.id}
            key={post.id}
            onDelete={
              canDeletePublicPost(viewerUsername, post.author.username)
                ? () => void handleDelete(post)
                : undefined
            }
            post={post}
          />
        ))}
      </section>

      {(hasMore || loadMoreError) && (
        <div className="mt-6 text-center">
          {loadMoreError && <p className="mb-2 text-sm text-text-secondary">{loadMoreError}</p>}
          {hasMore && (
            <button
              className="inline-flex h-9 items-center justify-center gap-2 rounded-md border border-border-default px-3 text-sm font-semibold text-text-secondary transition-colors hover:bg-hover hover:text-text-primary disabled:cursor-wait disabled:opacity-60"
              disabled={isLoadingMore}
              onClick={loadMore}
              type="button"
            >
              {isLoadingMore && <LoaderCircle className="h-4 w-4 animate-spin" />}
              さらに見る
            </button>
          )}
        </div>
      )}

      <div className="mt-8">
        <AdSlot label="一覧下部の広告" placement="feed.bottom" size="banner" />
      </div>
    </>
  )
}
