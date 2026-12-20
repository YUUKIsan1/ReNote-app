import Link from "next/link"
import { ChannelBadge } from "@/components/channels/ChannelBadge"
import type { MeChannelDistribution } from "@/types/me"

export function ChannelBreakdownTable({ rows }: { rows: MeChannelDistribution[] }) {
  return (
    <section className="rounded-xl border border-border-default bg-card p-5">
      <div>
        <h2 className="text-sm font-semibold text-text-primary">Channel breakdown</h2>
        <p className="mt-1 text-xs text-text-muted">メモ・タスク・承認の内訳</p>
      </div>
      <div className="mt-4 space-y-2">
        {rows.map((row) => {
          const content = (
            <>
              <div className="min-w-0 flex-1">
                {row.slug ? (
                  <ChannelBadge channel={{ id: row.id ?? 0, name: row.name, slug: row.slug, color: row.color }} />
                ) : (
                  <span className="text-sm font-semibold text-text-secondary">uncategorized</span>
                )}
              </div>
              <span className="text-xs text-text-muted">メモ {row.memo_count}</span>
              <span className="text-xs text-text-muted">タスク {row.task_count}</span>
              <span className="text-xs text-text-muted">承認 {row.approved_count}</span>
            </>
          )

          if (!row.slug) {
            return (
              <div className="flex items-center gap-3 rounded-lg border border-border-default bg-primary px-3 py-3" key="uncategorized">
                {content}
              </div>
            )
          }

          return (
            <Link
              href={`/channels/${row.slug}`}
              className="flex items-center gap-3 rounded-lg border border-border-default bg-primary px-3 py-3 transition-colors hover:bg-hover/50"
              key={row.slug}
            >
              {content}
            </Link>
          )
        })}
      </div>
    </section>
  )
}
