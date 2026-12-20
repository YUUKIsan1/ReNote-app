"use client"

import { useEffect, useState } from "react"
import { MessageSquare, Send } from "lucide-react"
import { createMemoComment, fetchMemoComments } from "@/lib/api/memo-comments"
import type { MemoComment } from "@/types/memo-comment"

export function MemoComments({ memoId }: { memoId: string }) {
  const [comments, setComments] = useState<MemoComment[]>([])
  const [body, setBody] = useState("")
  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let active = true

    fetchMemoComments(memoId)
      .then((nextComments) => {
        if (!active) return
        setComments(nextComments)
        setError(null)
      })
      .catch((commentsError: unknown) => {
        console.warn("[memo-comments] failed to load comments", commentsError)
        if (!active) return
        setComments([])
      })
      .finally(() => {
        if (!active) return
        setLoading(false)
      })

    return () => {
      active = false
    }
  }, [memoId])

  async function submitComment() {
    const nextBody = body.trim()
    if (!nextBody || submitting) return

    setSubmitting(true)
    setError(null)

    try {
      const comment = await createMemoComment(memoId, nextBody)
      setComments((current) => [...current, comment])
      setBody("")
    } catch (submitError) {
      console.error("[memo-comments] failed to create comment", submitError)
      setError("コメントを投稿できませんでした")
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <section className="mt-6 rounded-lg border border-border-default bg-card p-5 shadow-sm">
      <div className="flex items-center gap-2">
        <MessageSquare className="h-4 w-4 text-text-muted" />
        <h2 className="text-lg font-semibold text-text-primary">コメント ({comments.length})</h2>
      </div>

      <div className="mt-4 space-y-3">
        {loading ? (
          <p className="rounded-lg border border-border-default bg-primary p-4 text-sm text-text-muted">
            読み込み中...
          </p>
        ) : comments.length === 0 ? (
          <p className="rounded-lg border border-border-default bg-primary p-4 text-sm text-text-muted">
            まだコメントはありません
          </p>
        ) : (
          comments.map((comment) => (
            <article className="rounded-lg border border-border-default bg-primary p-4" key={comment.id}>
              <div className="flex items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="grid h-7 w-7 shrink-0 place-items-center rounded-md bg-secondary text-[11px] font-semibold text-text-primary ring-1 ring-border-default">
                    {comment.author.initials}
                  </span>
                  <span className="truncate text-sm font-semibold text-text-primary">
                    @{comment.author.username ?? "user"}
                  </span>
                </div>
                <time className="shrink-0 text-xs text-text-muted">{formatTimestamp(comment.created_at)}</time>
              </div>
              <p className="mt-3 whitespace-pre-wrap text-sm leading-7 text-text-primary">{comment.body}</p>
            </article>
          ))
        )}
      </div>

      <div className="mt-4 rounded-lg border border-border-default bg-primary p-4">
        <textarea
          className="min-h-28 w-full resize-none rounded-lg border border-border-default bg-secondary px-3 py-2 text-sm text-text-primary outline-none placeholder:text-text-muted focus:border-brand/60 focus:ring-2 focus:ring-brand/20"
          maxLength={1000}
          onChange={(event) => setBody(event.target.value)}
          placeholder="コメントを追加..."
          value={body}
        />
        <div className="mt-3 flex items-center justify-between gap-3">
          <p className="text-xs text-text-muted">{body.length}/1000</p>
          <button
            className="inline-flex h-11 items-center gap-2 rounded-lg bg-brand px-4 md:h-9 text-sm font-medium text-brand-foreground transition-colors hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-40"
            disabled={!body.trim() || submitting}
            onClick={submitComment}
            type="button"
          >
            <Send className="h-4 w-4" />
            {submitting ? "投稿中..." : "投稿"}
          </button>
        </div>
      </div>

      {error && (
        <p className="mt-3 rounded-lg border border-status-failed/30 bg-status-failed/10 px-3 py-2 text-sm text-status-failed">
          {error}
        </p>
      )}
    </section>
  )
}

function formatTimestamp(iso: string): string {
  const [, month, day, hour, minute] =
    iso.match(/^\d{4}-(\d{2})-(\d{2})T(\d{2}):(\d{2})/) ?? []

  if (!month || !day || !hour || !minute) return iso
  return `${Number(month)}/${Number(day)} ${hour}:${minute}`
}
