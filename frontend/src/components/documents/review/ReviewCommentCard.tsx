import type { ReactNode } from "react"
import type { ReviewComment } from "@/lib/api/document-review"

export function ReviewCommentCard({
  comment,
  children,
}: {
  comment: ReviewComment
  children?: ReactNode
}) {
  return (
    <article className="min-w-0 rounded-lg border border-border-default bg-card p-4 [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        <span className="font-semibold text-text-primary">
          {comment.author_name}
        </span>
        {comment.is_owner && (
          <span className="text-xs text-text-muted">作成者</span>
        )}
        <time className="text-xs text-text-muted" dateTime={comment.created_at}>
          {new Date(comment.created_at).toLocaleString("ja-JP", {
            timeZone: "Asia/Tokyo",
            month: "numeric",
            day: "numeric",
            hour: "2-digit",
            minute: "2-digit",
          })}
        </time>
        {comment.status === "resolved" && (
          <span className="rounded bg-brand-muted px-2 py-1 text-xs text-brand">
            解決済み
          </span>
        )}
      </div>
      <p className="mt-3 whitespace-pre-wrap text-sm leading-7 text-text-secondary">
        {comment.body}
      </p>
      {children}
    </article>
  )
}
