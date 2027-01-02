"use client"

/* User-provided image URLs can be hosted on any HTTPS domain, so Next Image cannot use a fixed remote allowlist here. */
/* eslint-disable @next/next/no-img-element */

import { isPostsEnabled } from "@/lib/launch-flags"
import { LoadingRows } from "@/components/common/LoadingRows"
import Link from "next/link"
import { ArrowLeft, ExternalLink, FileText, Presentation } from "lucide-react"
import { useEffect, useState } from "react"
import { useSearchParams } from "next/navigation"
import { fetchPublicProfile } from "@/lib/api/public-profile"
import type { PublicProfile } from "@/types/public-profile"
import { FollowButton } from "@/components/people/FollowButton"

const dateFormatter = new Intl.DateTimeFormat("ja-JP", {
  year: "numeric",
  month: "short",
  day: "numeric",
})

export function PublicProfileClient({ username }: { username: string }) {
  const searchParams = useSearchParams()
  const [data, setData] = useState<PublicProfile | null>(null)
  const [error, setError] = useState<string | null>(null)
  const returnToPeople = searchParams.get("from") === "people"
  const fromMe = searchParams.get("from") === "me"
  const postsEnabled = isPostsEnabled()
  const [returnHref, returnLabel] = fromMe
    ? ["/me", "マイページへ戻る"]
    : returnToPeople
      ? ["/people", "Peopleへ戻る"]
      : postsEnabled
        ? ["/posts", "公開タイムラインへ戻る"]
        : ["/", "トップへ戻る"]

  useEffect(() => {
    fetchPublicProfile(username)
      .then(setData)
      .catch((reason: unknown) =>
        setError(reason instanceof Error ? reason.message : "プロフィールを取得できませんでした"),
      )
  }, [username])

  if (error) {
    return (
      <div className="mx-auto flex min-h-full w-full max-w-3xl flex-col justify-center px-4 py-10 sm:px-6">
        <p className="text-sm text-text-secondary">{error}</p>
        <Link className="mt-4 inline-flex items-center gap-2 text-sm text-brand hover:text-brand-hover" href={returnHref}>
          <ArrowLeft className="h-4 w-4" />
          {returnLabel}
        </Link>
      </div>
    )
  }

  if (!data) {
    return (
      <LoadingRows label="プロフィールを読み込み中..." className="mx-auto max-w-3xl px-4 py-10 sm:px-6" />
    )
  }

  const { profile, posts } = data

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-6 sm:px-6 sm:py-8">
      <Link
        className="inline-flex items-center gap-1.5 text-xs text-text-muted transition-colors hover:text-text-primary"
        href={returnHref}
      >
        <ArrowLeft className="h-3.5 w-3.5" />
        {returnLabel}
      </Link>

      <section className="mt-5 border-b border-border-default pb-5">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex min-w-0 items-start gap-3">
            {profile.avatar_url ? (
              <img alt={`${profile.display_name}のプロフィール画像`} className="h-12 w-12 shrink-0 rounded-full border border-border-default object-cover" referrerPolicy="no-referrer" src={profile.avatar_url} />
            ) : (
              <span className="grid h-12 w-12 shrink-0 place-items-center rounded-full bg-brand text-sm font-semibold text-brand-foreground">
                {profile.initials}
              </span>
            )}
            <div className="min-w-0">
              <h1 className="break-words text-xl font-semibold text-text-primary">{profile.display_name}</h1>
              <p className="mt-0.5 text-sm text-text-muted">@{profile.username}</p>
              <dl className="mt-3 flex items-center gap-4 text-sm text-text-secondary">
                <div className="flex items-baseline gap-1">
                  <dt className="order-2 text-text-muted">フォロー中</dt>
                  <dd className="font-semibold text-text-primary">{profile.following_count}</dd>
                </div>
                <div className="flex items-baseline gap-1">
                  <dt className="order-2 text-text-muted">フォロワー</dt>
                  <dd className="font-semibold text-text-primary">{profile.followers_count}</dd>
                </div>
              </dl>
              <p className="mt-3 whitespace-pre-wrap text-sm leading-6 text-text-secondary">
                {profile.bio || "このプロフィールには、まだ紹介文がありません。"}
              </p>
              {Object.values(profile.social_links).some(Boolean) && (
                <div className="mt-3 flex flex-wrap gap-2">
                  {[
                    ["x", "X"],
                    ["github", "GitHub"],
                    ["website", "Webサイト"],
                  ].map(([key, label]) => {
                    const href = profile.social_links[key as keyof typeof profile.social_links]
                    if (!href) return null
                    return (
                      <a className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border-default px-2.5 text-xs font-semibold text-text-secondary transition-colors hover:bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40" href={href} key={key} rel="noreferrer" target="_blank">
                        {label}<ExternalLink aria-hidden className="h-3.5 w-3.5" />
                      </a>
                    )
                  })}
                </div>
              )}
            </div>
          </div>
          <div className="shrink-0 sm:pt-1">
            <FollowButton
              initials={profile.initials}
              publicId={profile.public_id}
              username={profile.username}
            />
          </div>
        </div>
      </section>

      {postsEnabled && (
        <section className="mt-6">
          <div className="flex items-baseline justify-between gap-3">
            <h2 className="text-sm font-semibold text-text-primary">公開した投稿</h2>
            <span className="text-[11px] text-text-muted">{posts.length}件</span>
          </div>

          {posts.length === 0 ? (
            <div className="mt-3 rounded-lg border border-dashed border-border-default px-4 py-8 text-center">
              <FileText className="mx-auto h-5 w-5 text-text-muted" />
              <p className="mt-2 text-sm text-text-secondary">公開された投稿はまだありません</p>
            </div>
          ) : (
            <div className="mt-2 divide-y divide-border-default border-t border-border-default">
              {posts.map((post) => {
                const isSlide = post.post_format === "slide"
                const FormatIcon = isSlide ? Presentation : FileText

                return (
                  <article className="py-3.5" key={post.id}>
                    <div className="flex items-center gap-2 text-xs text-text-muted">
                      <span className="inline-flex items-center gap-1">
                        <FormatIcon className="h-3 w-3" />
                        {isSlide ? "スライド" : "テキスト"}
                      </span>
                      <span aria-hidden>·</span>
                      <time dateTime={post.published_at}>
                        {dateFormatter.format(new Date(post.published_at))}
                      </time>
                    </div>
                    <h3 className="mt-1 text-base font-semibold leading-snug text-text-primary">
                      <Link
                        className="transition-colors hover:text-brand"
                        href={fromMe ? `/p/${post.slug}?from=me` : "/p/" + post.slug}
                      >
                        {post.title}
                      </Link>
                    </h3>
                    {post.excerpt && (
                      <p className="mt-1 line-clamp-2 text-sm leading-5 text-text-secondary">{post.excerpt}</p>
                    )}
                  </article>
                )
              })}
            </div>
          )}
        </section>
      )}
    </div>
  )
}
