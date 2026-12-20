import Link from "next/link"
import { CalendarDays, ExternalLink, Flame, Pencil, Radio } from "lucide-react"
import { ChannelBadge } from "@/components/channels/ChannelBadge"
import type { MeData } from "@/types/me"

export function PilotHeader({ data }: { data: MeData }) {
  const statement = data.user.pilot_statement.trim()
  const username = data.user.username ?? "user"
  const publicId = data.user.public_id ?? "ID未設定"

  return (
    <section className="rounded-xl border border-border-default bg-card p-6">
      <div className="flex flex-col gap-6 lg:flex-row lg:items-start lg:justify-between">
        <div className="flex min-w-0 items-start gap-4">
          <span className="grid h-14 w-14 shrink-0 place-items-center rounded-xl bg-brand text-base font-semibold text-brand-foreground">
            {data.user.initials}
          </span>
          <div className="min-w-0">
            <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-text-muted">
              My page / Pilot profile
            </p>
            <h1 className="mt-2 truncate text-2xl font-semibold text-text-primary">
              @{username}
            </h1>
            <p className="mt-1 text-sm text-text-secondary">ID: {publicId}</p>
            <p className={`mt-4 max-w-2xl text-sm italic leading-6 ${statement ? "text-text-secondary" : "text-text-muted"}`}>
              {statement || "操縦哲学を 1 行で。例: 深夜に判断する人。"}
            </p>
            <div className="mt-4 flex flex-wrap gap-2">
              {data.pinned_channels.length === 0 ? (
                <Link
                  href="/channels"
                  className="rounded-full border border-border-default bg-primary px-3 py-1 text-xs text-text-muted transition-colors hover:bg-hover hover:text-text-primary"
                >
                  よく使う領域をピン留め
                </Link>
              ) : (
                data.pinned_channels.map((channel) => (
                  <ChannelBadge channel={channel} href={`/channels/${channel.slug}`} key={channel.id} size="sm" />
                ))
              )}
            </div>
            <div className="mt-4 flex flex-wrap gap-3 text-xs text-text-muted">
              <span className="inline-flex items-center gap-1.5">
                <Flame className="h-3.5 w-3.5 text-status-approved" />
                連続判断 {data.streak}日
              </span>
              <span className="inline-flex items-center gap-1.5">
                <CalendarDays className="h-3.5 w-3.5" />
                開始 {formatMonth(data.user.created_at)}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <Radio className="h-3.5 w-3.5" />
                最終確認 {formatLastSeen(data.user.last_seen_at)}
              </span>
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href={`/u/${username}`}
            className="inline-flex h-9 items-center justify-center gap-2 rounded-lg border border-border-default px-3 text-sm font-medium text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
          >
            <ExternalLink className="h-4 w-4" />
            公開プロフィール
          </Link>
          <Link
          href="/me/edit"
          className="inline-flex h-9 items-center justify-center gap-2 rounded-lg border border-border-default px-3 text-sm font-medium text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
        >
          <Pencil className="h-4 w-4" />
          編集
          </Link>
        </div>
      </div>
    </section>
  )
}

function formatMonth(iso: string): string {
  const date = new Date(iso)
  return date.toLocaleDateString("ja-JP", { month: "short", year: "numeric" })
}

function formatLastSeen(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return "now"
  return date.toLocaleDateString("ja-JP", { month: "numeric", day: "numeric" })
}
