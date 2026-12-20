"use client"

import Link from "next/link"
import { Heart, MessageCircle, Repeat2, Send, Trash2 } from "lucide-react"
import { SlidePreview } from "@/components/documents/SlidePreview"
import { formatPostFeedTime } from "@/lib/posts/feed-time"
import type { PublicPostCard } from "@/types/public-posts"

export function PublicPostFeedCard({
  deleting = false,
  onDelete,
  post,
}: {
  deleting?: boolean
  onDelete?: () => void
  post: PublicPostCard
}) {
  const href = `/p/${post.slug}`
  const profileHref = `/u/${post.author.username}`
  const body = post.excerpt?.trim() || ""

  return (
    <article className="px-4 py-4">
      <div className="flex items-start gap-3">
        <Link
          aria-label={`${post.author.display_name}のプロフィール`}
          className="grid h-11 w-11 shrink-0 place-items-center overflow-hidden rounded-full bg-brand md:h-10 md:w-10 text-xs font-semibold text-brand-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
          href={profileHref}
        >
          {post.author.initials}
        </Link>
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2">
            <Link
              className="truncate text-sm font-semibold text-text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
              href={profileHref}
            >
              {post.author.display_name}
            </Link>
            <Link className="truncate text-xs text-text-muted hover:text-text-secondary" href={profileHref}>
              @{post.author.username}
            </Link>
            <time className="ml-auto shrink-0 text-xs text-text-muted" dateTime={post.published_at}>
              {formatPostFeedTime(post.published_at)}
            </time>
          </div>
          <Link className="mt-1.5 block focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40" href={href}>
            <h2 className="text-[15px] font-semibold leading-6 text-text-primary">{post.title}</h2>
            {body ? <p className="mt-1 text-sm leading-6 text-text-secondary">{body}</p> : null}
          </Link>
          {post.slide_url ? (
            <div className="mt-3">
              <SlidePreview compact url={post.slide_url} />
            </div>
          ) : null}
          <div className="mt-3 flex flex-wrap items-center gap-1 text-text-muted md:gap-5">
            <FeedAction href={href} label="この投稿を開く">
              <Heart className="h-4 w-4" />
            </FeedAction>
            <FeedAction href={href} label="この投稿を開く">
              <MessageCircle className="h-4 w-4" />
            </FeedAction>
            <FeedAction href={href} label="この投稿を開く">
              <Repeat2 className="h-4 w-4" />
            </FeedAction>
            <FeedAction href={href} label="この投稿を開く">
              <Send className="h-4 w-4" />
            </FeedAction>
            {onDelete ? (
              <button
                aria-label="この投稿を削除"
                className="ml-auto inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md md:h-8 md:w-8 text-text-muted transition-colors hover:bg-status-failed/10 hover:text-status-failed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 disabled:opacity-50"
                disabled={deleting}
                onClick={onDelete}
                type="button"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </article>
  )
}

function FeedAction({
  children,
  href,
  label,
}: {
  children: React.ReactNode
  href: string
  label: string
}) {
  return (
    <Link
      aria-label={label}
      className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md transition-colors md:h-8 md:w-8 hover:bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
      href={href}
    >
      {children}
    </Link>
  )
}
