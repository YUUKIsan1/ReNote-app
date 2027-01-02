"use client"

import { useEffect, useId, useMemo, useRef, useState } from "react"
import Link from "next/link"
import { MessageSquare } from "lucide-react"
import { AppLockScreen } from "@/components/security/AppLockScreen"
import { observeLock, type LockView } from "@/lib/auth/app-lock/session"
import { ReNoteMark } from "@/components/layout/ReNoteMark"
import { createSupabaseBrowserClient } from "@/lib/supabase/client"
import {
  groupReviewComments,
  reviewBlocks,
  type ReviewBlock,
} from "@/lib/documents/review-blocks"
import {
  sendReviewComment,
  type PublicReview,
  type ReviewPostingPermit,
  type ReviewComment,
} from "@/lib/api/document-review"
import { ReviewMarkdown } from "./ReviewMarkdown"
import { ReviewCommentCard } from "./ReviewCommentCard"

type ReviewIdentity = {
  viewer: string | null | undefined
  lock?: LockView
  permit?: ReviewPostingPermit
}

export function PublicReviewPage({
  review,
  slug,
}: {
  review: PublicReview
  slug: string
}) {
  const [identity, setIdentity] = useState<ReviewIdentity>({
    viewer: undefined,
  })
  useEffect(() => {
    let active = true
    let owner: string | null | undefined
    let stop: (() => void) | undefined
    let controller: AbortController | undefined
    function revoke() {
      controller?.abort()
      controller = undefined
    }
    function select(viewer: string | null) {
      if (!active || owner === viewer) return
      stop?.()
      revoke()
      owner = viewer
      if (!viewer || !review.allow_comments) {
        setIdentity({ viewer })
        return
      }
      // The reader is public. Only submission on behalf of a local account
      // requires the device lock, including while auth.getSession is pending.
      stop = observeLock(viewer, (lock) => {
        if (lock.locked) {
          revoke()
          setIdentity({ viewer, lock })
        } else {
          controller ??= new AbortController()
          setIdentity({
            viewer,
            permit: { owner: viewer, signal: controller.signal },
          })
        }
      })
    }
    let unsubscribe: (() => void) | undefined
    try {
      const { data } = createSupabaseBrowserClient().auth.onAuthStateChange(
        (_event, session) => select(session?.user.id ?? null),
      )
      unsubscribe = () => data.subscription.unsubscribe()
    } catch {
      queueMicrotask(() => select(null))
    }
    return () => {
      active = false
      unsubscribe?.()
      stop?.()
      revoke()
    }
  }, [review.allow_comments])
  return (
    <ReviewReader
      key={slug + ":" + (identity.viewer ?? "guest")}
      review={review}
      slug={slug}
      identity={identity}
    />
  )
}

function ReviewReader({
  review,
  slug,
  identity,
}: {
  review: PublicReview
  slug: string
  identity: ReviewIdentity
}) {
  const [comments, setComments] = useState(review.comments)
  const blocks = useMemo(() => reviewBlocks(review.body), [review.body])
  const groups = useMemo(
    () => groupReviewComments(blocks, comments),
    [blocks, comments],
  )
  const add = (comment: ReviewComment) =>
    setComments((previous) => [...previous, comment])
  function thread(
    section: Pick<ReviewBlock, "section_key" | "section_excerpt">,
    items: ReviewComment[],
  ) {
    return (
      <ReviewThread
        key={section.section_key}
        section={section}
        comments={items}
        slug={slug}
        identity={identity}
        enabled={review.allow_comments}
        onAdded={add}
      />
    )
  }
  return (
    <main className="min-h-dvh bg-primary text-text-primary">
      <article className="mx-auto w-full max-w-3xl px-4 pb-12 pt-6 [overflow-wrap:anywhere] sm:px-8 sm:pt-12">
        <div className="mb-10 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <ReNoteMark className="size-6" />
            ReNote
          </div>
          <span className="rounded-full border border-border-default px-3 py-1 text-xs text-text-muted">
            確認用ドキュメント
          </span>
        </div>
        <header className="mb-8 border-b border-border-default pb-7">
          <h1 className="text-3xl font-semibold leading-snug tracking-tight sm:text-4xl">
            {review.title}
          </h1>
          <p className="mt-4 text-sm text-text-secondary">
            {review.author.display_name}
          </p>
          <p className="mt-2 text-xs text-text-muted">
            最終更新{" "}
            {new Date(review.updated_at).toLocaleDateString("ja-JP", {
              timeZone: "Asia/Tokyo",
            })}{" "}
            · 現在の内容を表示しています
          </p>
        </header>
        {!review.allow_comments && (
          <p className="mb-6 rounded-lg border border-border-default p-4 text-sm text-text-muted">
            コメントは受け付けていません
          </p>
        )}
        <ReviewMarkdown
          httpsImagesOnly
          markdown={review.body}
          renderComments={(block) =>
            thread(block, groups.blocks.get(block.section_key) ?? [])
          }
        />
        <section
          className="mt-10 border-t border-border-default pt-6"
          aria-label="ドキュメント全体へのコメント"
        >
          <h2 className="mb-2 text-base font-semibold">
            ドキュメント全体へのコメント
          </h2>
          {thread({ section_key: "doc", section_excerpt: "" }, groups.document)}
        </section>
        {groups.moved.length > 0 && (
          <section
            className="mt-8 space-y-3"
            aria-label="位置が変わったコメント"
          >
            <h2 className="text-base font-semibold">位置が変わったコメント</h2>
            <p className="text-sm text-text-muted">
              編集前の箇所へのコメントです。
            </p>
            {groups.moved.map((comment) => (
              <div key={comment.id}>
                <p className="mb-2 border-l-2 border-border-default pl-3 text-sm text-text-muted">
                  {comment.section_excerpt || "元の箇所"}
                </p>
                <ReviewCommentCard comment={comment} />
              </div>
            ))}
          </section>
        )}
        <footer className="mt-14 border-t border-border-default pt-7 text-center">
          <Link
            className="inline-flex min-h-11 items-center justify-center text-sm text-text-muted underline underline-offset-4 hover:text-text-primary"
            href="/login?next=%2Fdashboard"
          >
            ReNote で自分の制作を管理する（無料）
          </Link>
        </footer>
      </article>
    </main>
  )
}
type ComposerProps = {
  section: Pick<ReviewBlock, "section_key" | "section_excerpt">
  slug: string
  identity: ReviewIdentity
  onAdded: (comment: ReviewComment) => void
}
function ReviewThread({
  comments,
  enabled,
  ...composer
}: ComposerProps & { comments: ReviewComment[]; enabled: boolean }) {
  // Mount on first use and retain drafts on collapse. Locking unmounts the composer.
  const [open, setOpen] = useState<boolean | null>(null)
  const panelId = useId()
  const lock = composer.identity.lock
  return (
    <div className="mt-2 min-w-0">
      <button
        type="button"
        className="inline-flex min-h-11 items-center gap-2 rounded-md px-3 text-sm text-text-muted hover:bg-hover hover:text-text-primary focus-visible:outline-2 focus-visible:outline-brand"
        aria-expanded={!!open}
        aria-controls={panelId}
        onClick={() => setOpen(!open)}
      >
        <MessageSquare className="size-4" aria-hidden />
        コメント{comments.length > 0 ? ` ${comments.length}` : ""}
      </button>
      {open !== null && (
        <div
          hidden={!open}
          id={panelId}
          className="mt-2 space-y-3 rounded-xl border border-border-default bg-secondary p-3 sm:p-4"
        >
          {comments.map((comment) => (
            <ReviewCommentCard key={comment.id} comment={comment} />
          ))}
          {comments.length === 0 && (
            <p className="py-2 text-sm text-text-muted">
              まだコメントはありません
            </p>
          )}
          {!enabled ? (
            <p className="text-sm text-text-muted">
              コメントは受け付けていません
            </p>
          ) : lock ? (
            <UnlockForComment view={lock} />
          ) : (
            <ReviewComposer {...composer} />
          )}
        </div>
      )}
    </div>
  )
}

function UnlockForComment({ view }: { view: LockView }) {
  const [show, setShow] = useState(false)
  return (
    <>
      <button
        type="button"
        className="action-secondary min-h-11"
        onClick={() => setShow(true)}
      >
        ロックを解除してコメントする
      </button>
      {show && (
        <AppLockScreen
          key={view.attempt}
          view={view}
          onDismiss={() => setShow(false)}
        />
      )}
    </>
  )
}

function ReviewComposer({ section, slug, identity, onAdded }: ComposerProps) {
  const { viewer, permit } = identity
  const [name, setName] = useState("")
  const [body, setBody] = useState("")
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("")
  const sending = useRef(false),
    alive = useRef(true)
  const nameId = useId(),
    bodyId = useId()
  const remaining = 1000 - Array.from(body.trim()).length
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (
      sending.current ||
      viewer === undefined ||
      (viewer && (!permit || permit.signal.aborted))
    )
      return
    sending.current = true
    setBusy(true)
    setError("")
    try {
      const comment = await sendReviewComment(
        slug,
        viewer,
        {
          ...section,
          body,
          ...(!viewer ? { author_name: name } : {}),
        },
        permit,
      )
      if (alive.current && !permit?.signal.aborted) {
        onAdded(comment)
        setBody("")
      }
    } catch (reason) {
      if (alive.current)
        setError(
          reason instanceof Error
            ? reason.message
            : "コメントを送信できませんでした",
        )
    } finally {
      sending.current = false
      if (alive.current) setBusy(false)
    }
  }
  return (
    <form
      onSubmit={submit}
      className="space-y-3 border-t border-border-default pt-4"
    >
      {viewer === undefined ? (
        <p className="text-sm text-text-muted" role="status">
          ログイン状態を確認しています…
        </p>
      ) : viewer ? (
        <p className="text-sm text-text-muted">
          ログイン中の表示名で投稿します
        </p>
      ) : (
        <div>
          <label
            htmlFor={nameId}
            className="mb-2 block text-sm text-text-secondary"
          >
            表示名（必須）
          </label>
          <input
            id={nameId}
            required
            value={name}
            onChange={(event) => setName(event.target.value)}
            disabled={busy}
            autoComplete="nickname"
            className="min-h-11 w-full rounded-md border border-border-default bg-primary px-3 text-base text-text-primary focus-visible:outline-2 focus-visible:outline-brand"
          />
          <p className="mt-1 text-xs text-text-muted">1〜40文字</p>
        </div>
      )}
      <div>
        <label
          htmlFor={bodyId}
          className="mb-2 block text-sm text-text-secondary"
        >
          コメント（必須）
        </label>
        <textarea
          id={bodyId}
          required
          rows={3}
          value={body}
          onChange={(event) => setBody(event.target.value)}
          disabled={busy}
          className="w-full resize-y rounded-md border border-border-default bg-primary p-3 text-base text-text-primary focus-visible:outline-2 focus-visible:outline-brand"
        />
        <p
          className={`mt-1 text-right text-xs ${remaining < 0 ? "text-status-failed" : "text-text-muted"}`}
          aria-live="polite"
        >
          残り {remaining} 文字
        </p>
      </div>
      {error && (
        <p role="alert" className="text-sm text-status-failed">
          {error}
        </p>
      )}
      <button
        type="submit"
        className="action-primary min-h-11"
        disabled={
          busy ||
          viewer === undefined ||
          !body.trim() ||
          remaining < 0 ||
          (!viewer && (!name.trim() || Array.from(name.trim()).length > 40))
        }
        aria-busy={busy}
      >
        {busy ? "送信中…" : "コメントを送信"}
      </button>
    </form>
  )
}
