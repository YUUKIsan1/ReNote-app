"use client"

import { isPostsEnabled } from "@/lib/launch-flags"
import { LoadingRows } from "@/components/common/LoadingRows"
import { ActionLabel } from "@/components/common/ActionFeedback"
import Link from "next/link"
import { ArrowLeft, FileText, Presentation, Trash2 } from "lucide-react"
import { SlidePreview } from "@/components/documents/SlidePreview"
import { useEffect, useRef, useState } from "react"
import { ReadingToc, useReadingChrome } from "@/components/reading/ReadingMode"
import { useRouter, useSearchParams } from "next/navigation"
import { AdSlot } from "@/components/ads/AdSlot"
import { PublicPostBody } from "@/components/ads/PublicPostBody"
import { useConfirmDialog } from "@/components/common/ConfirmDialogProvider"
import { deleteDocument } from "@/lib/api/documents"
import { fetchMeProfile } from "@/lib/api/me"
import { fetchPublicPost } from "@/lib/api/public-post"
import { canDeletePublicPost } from "@/lib/posts/can-delete-post"
import type { PublicPost } from "@/types/public-post"
import { PublicLegalLinks } from "@/components/legal/PublicLegalFooter"
import { FollowButton } from "@/components/people/FollowButton"

export function PublicPostClient({ slug }: { slug: string }) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const fromMe = searchParams.get("from") === "me"
  const postsEnabled = isPostsEnabled()
  const timelineHref = postsEnabled ? "/posts" : "/"
  const myPostsHref = postsEnabled ? "/me/posts" : "/me"
  const myPostsLabel = postsEnabled ? "自分の投稿へ戻る" : "マイページへ戻る"
  const confirmDelete = useConfirmDialog()
  const [data, setData] = useState<PublicPost | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [viewerUsername, setViewerUsername] = useState<string | null>(null)
  const [deleting, setDeleting] = useState(false)
  const articleRef = useRef<HTMLElement>(null)

  useEffect(() => {
    fetchPublicPost(slug)
      .then(setData)
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "投稿を取得できませんでした"))
  }, [slug])

  useEffect(() => {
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
  }, [])

  useReadingChrome(Boolean(data) && !error)

  if (error) {
    return (
      <div className="mx-auto flex min-h-full w-full max-w-3xl flex-col justify-center px-4 py-10 sm:px-6">
        <p className="text-sm text-text-secondary">{error}</p>
        <Link className="mt-4 inline-flex items-center gap-2 text-sm text-brand hover:text-brand-hover" href={timelineHref}>
          <ArrowLeft className="h-4 w-4" />
          {postsEnabled ? "公開タイムラインへ戻る" : "トップへ戻る"}
        </Link>
      </div>
    )
  }

  if (!data) {
    return (
      <LoadingRows label="投稿を読み込み中..." className="mx-auto max-w-3xl px-4 py-10 sm:px-6" />
    )
  }

  const { post } = data
  const publishedAt = new Intl.DateTimeFormat("ja-JP", {
    year: "numeric",
    month: "short",
    day: "numeric",
  }).format(new Date(post.published_at))
  const isSlide = post.post_format === "slide"
  const canDelete = Boolean(post.id) && canDeletePublicPost(viewerUsername, post.author.username)

  async function handleDelete() {
    if (!post.id || deleting) return
    const confirmed = await confirmDelete({
      title: "公開済みの投稿を削除しますか？",
      description: "公開ページも削除され、URLから読めなくなります。",
    })
    if (!confirmed) return

    setDeleting(true)
    setError(null)
    try {
      await deleteDocument(post.id)
      router.push(fromMe ? myPostsHref : timelineHref)
    } catch (deleteError) {
      console.error("[posts] failed to delete published post", deleteError)
      setError("投稿を削除できませんでした")
      setDeleting(false)
    }
  }

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-6 sm:px-6 sm:py-8">
      <Link
        aria-label={fromMe ? myPostsLabel : `@${post.author.username} の公開プロフィールへ戻る`}
        className="inline-flex min-h-11 items-center gap-1.5 py-2 text-sm text-text-muted transition-colors hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50"
        href={fromMe ? myPostsHref : "/u/" + encodeURIComponent(post.author.username)}
      >
        <ArrowLeft className="h-4 w-4" />
        {fromMe ? myPostsLabel : `@${post.author.username} のプロフィールへ戻る`}
      </Link>

      <div className="mt-4">
        <AdSlot label="記事上部の広告" placement="post.top" size="banner" />
      </div>

      <article className="mt-6" ref={articleRef}>
        <header className="border-b border-border-default pb-5">
          <div className="flex flex-wrap items-center gap-2 text-xs text-text-muted">
            <span className="inline-flex items-center gap-1">
              {isSlide ? <Presentation className="h-3 w-3" /> : <FileText className="h-3 w-3" />}
              {isSlide ? "スライド" : "テキスト"}
            </span>
            <span aria-hidden>·</span>
            <time dateTime={post.published_at}>{publishedAt}</time>
          </div>

          <h1 className="mt-3 break-words text-2xl font-semibold leading-snug text-text-primary sm:text-[1.75rem]">
            {post.title}
          </h1>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
            <Link
              className="inline-flex min-w-0 items-center gap-2 text-sm text-text-secondary hover:text-brand"
              href={"/u/" + post.author.username}
            >
              <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-brand text-[10px] font-semibold text-brand-foreground">
                {post.author.initials}
              </span>
              <span className="truncate font-semibold text-text-primary">{post.author.display_name}</span>
            </Link>
            <div className="flex flex-wrap items-center gap-2">
              {canDelete ? (
                <button
                  aria-busy={deleting}
                  className="action-danger"
                  disabled={deleting}
                  onClick={() => void handleDelete()}
                  type="button"
                >
                  <ActionLabel busy={deleting} pendingText="削除中…" icon={<Trash2 className="h-4 w-4" />}>削除</ActionLabel>
                </button>
              ) : null}
              <FollowButton
                initials={post.author.initials}
                publicId={post.author.public_id}
                username={post.author.username}
              />
            </div>
          </div>

          {post.tags?.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-1">
              {post.tags.map((tag) => (
                <span className="rounded px-1.5 py-0.5 text-[11px] font-medium text-text-muted" key={tag}>
                  #{tag}
                </span>
              ))}
            </div>
          )}
        </header>

        {post.slide_url ? (
          <div className="mt-5">
            <SlidePreview url={post.slide_url} />
          </div>
        ) : null}

        <PublicPostBody body={post.body} showMidAd={!isSlide} />
      </article>
      <ReadingToc bodyRef={articleRef} contentKey={post.body} />

      <div className="mt-8">
        <AdSlot label="本文下の広告" placement="post.bottom" size="rectangle" />
      </div>

      <footer className="mt-8 border-t border-border-default pt-4 text-center text-[11px] text-text-muted">
        <Link className="hover:text-brand" href={"/u/" + post.author.username}>
          @{post.author.username} の公開ページ
        </Link>
        <div className="mt-3">
          <PublicLegalLinks />
        </div>
      </footer>
    </div>
  )
}
