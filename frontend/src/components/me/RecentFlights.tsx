import Link from "next/link"
import { AlertCircle, Check, Circle, Clock3, Pencil, RefreshCw, Sparkles } from "lucide-react"
import { ChannelBadge } from "@/components/channels/ChannelBadge"
import type { MeFlight } from "@/types/me"

export function RecentFlights({
  flights,
  title = "直近の操縦記録",
  caption = "保存・承認・AI 提案",
  countLabel = "最新 5 件",
}: {
  flights: MeFlight[]
  title?: string
  caption?: string
  countLabel?: string
}) {
  if (flights.length === 0) {
    return (
      <section className="rounded-xl border border-border-default bg-card p-6 text-center">
        <Circle className="mx-auto h-6 w-6 text-text-muted" />
        <p className="mt-3 text-sm text-text-muted">操縦記録はまだありません。最初のメモを書いてみましょう</p>
        <Link
          href="/memos"
          className="mt-4 inline-flex h-9 items-center rounded-lg bg-brand px-4 text-sm font-medium text-brand-foreground hover:bg-brand-hover"
        >
          Quick memo
        </Link>
      </section>
    )
  }

  return (
    <section className="rounded-xl border border-border-default bg-card p-5">
      <div className="mb-3 flex items-center justify-between">
        <div>
          <h2 className="text-sm font-semibold text-text-primary">{title}</h2>
          <p className="mt-1 text-xs text-text-muted">{caption}</p>
        </div>
        <span className="text-xs text-text-muted">{countLabel}</span>
      </div>
      <div className="space-y-1">
        {flights.map((flight) => {
          const Icon = iconFor(flight.kind)
          return (
            <Link
              href={flight.href}
              className="flex items-center gap-3 rounded-lg px-2 py-2 transition-colors hover:bg-hover/50"
              key={flight.id}
            >
              <span className="grid h-8 w-8 shrink-0 place-items-center rounded-md bg-primary text-text-muted">
                <Icon className="h-4 w-4" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm text-text-primary">{flight.title}</span>
                <span className="mt-1 flex flex-wrap items-center gap-2 text-xs text-text-muted">
                  <span>{labelFor(flight.kind)}</span>
                  {flight.channel && <ChannelBadge channel={flight.channel} size="sm" />}
                </span>
              </span>
              <time className="shrink-0 text-[11px] text-text-muted">{formatDate(flight.created_at)}</time>
            </Link>
          )
        })}
      </div>
    </section>
  )
}

function iconFor(kind: MeFlight["kind"]) {
  if (kind === "approved") return Check
  if (kind === "revising") return RefreshCw
  if (kind === "ai_sugg") return Sparkles
  if (kind === "pending" || kind === "in_progress" || kind === "waiting_approval") return Clock3
  if (kind === "failed") return AlertCircle
  return Pencil
}

function labelFor(kind: MeFlight["kind"]) {
  if (kind === "approved") return "判断を承認"
  if (kind === "revising") return "修正中"
  if (kind === "ai_sugg") return "AI 提案"
  if (kind === "stored") return "保存"
  if (kind === "pending") return "待機中"
  if (kind === "in_progress") return "進行中"
  if (kind === "waiting_approval") return "承認待ち"
  if (kind === "failed") return "失敗"
  return "作成"
}

function formatDate(iso: string) {
  const date = new Date(iso)
  return `${date.getMonth() + 1}/${date.getDate()}`
}
