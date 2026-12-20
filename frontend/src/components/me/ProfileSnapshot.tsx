import Link from "next/link"
import { Activity, Compass, Layers3, UserRound } from "lucide-react"
import { ChannelBadge } from "@/components/channels/ChannelBadge"
import type { MeData, MeFlight } from "@/types/me"

export function ProfileSnapshot({ data }: { data: MeData }) {
  const topChannel = [...data.channel_distribution].sort((a, b) => b.total_events - a.total_events)[0]
  const latestFlight = data.recent_flights[0]
  const statement = data.user.pilot_statement.trim()

  return (
    <section className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
      <SnapshotCard
        icon={UserRound}
        label="自分像"
        title={statement ? "操縦哲学あり" : "操縦哲学は未設定"}
        body={statement || "プロフィール編集で 1 行だけ足すと、自分のページとして読みやすくなります。"}
        href="/me/edit"
      />
      <SnapshotCard
        icon={Activity}
        label="直近"
        title={latestFlight ? labelFor(latestFlight.kind) : "まだ記録なし"}
        body={latestFlight ? latestFlight.title : "最初のメモを書くと、ここに最近の保存や承認が並びます。"}
        href={latestFlight?.href ?? "/memos"}
      />
      <SnapshotCard
        icon={Layers3}
        label="集中領域"
        title={topChannel ? `${topChannel.percentage}%` : "分類なし"}
        body={
          topChannel ? (
            topChannel.slug ? (
              <ChannelBadge channel={{ id: topChannel.id ?? 0, name: topChannel.name, slug: topChannel.slug, color: topChannel.color }} />
            ) : (
              "未分類の記録が中心です。"
            )
          ) : (
            "チャンネルを作ると、どこに力を使っているかが見えます。"
          )
        }
        href={topChannel?.slug ? `/channels/${topChannel.slug}` : "/channels"}
      />
      <SnapshotCard
        icon={Compass}
        label="次の一手"
        title={nextActionTitle(data)}
        body={nextActionBody(data)}
        href={nextActionHref(data)}
      />
    </section>
  )
}

function SnapshotCard({
  icon: Icon,
  label,
  title,
  body,
  href,
}: {
  icon: typeof UserRound
  label: string
  title: string
  body: React.ReactNode
  href: string
}) {
  return (
    <Link
      href={href}
      className="group flex min-h-[132px] flex-col rounded-xl border border-border-default bg-card p-4 transition-colors hover:bg-hover/60"
    >
      <div className="flex items-center justify-between gap-3">
        <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-text-muted">{label}</span>
        <span className="grid h-8 w-8 place-items-center rounded-lg bg-primary text-text-muted transition-colors group-hover:text-text-secondary">
          <Icon className="h-4 w-4" />
        </span>
      </div>
      <p className="mt-4 truncate text-base font-semibold text-text-primary">{title}</p>
      <div className="mt-2 line-clamp-2 text-sm leading-6 text-text-muted">{body}</div>
    </Link>
  )
}

function labelFor(kind: MeFlight["kind"]): string {
  if (kind === "approved") return "判断を承認"
  if (kind === "revising") return "修正中"
  if (kind === "ai_sugg") return "AI 提案"
  if (kind === "stored") return "メモ保存"
  if (kind === "pending") return "待機中"
  if (kind === "in_progress") return "進行中"
  if (kind === "waiting_approval") return "承認待ち"
  if (kind === "failed") return "失敗"
  return "メモ作成"
}

function nextActionTitle(data: MeData): string {
  if (!data.user.pilot_statement.trim()) return "自己宣言を書く"
  if (data.pinned_channels.length === 0) return "領域をピン留め"
  if (data.recent_flights.length === 0) return "最初の記録を作る"
  return "操縦記録を見る"
}

function nextActionBody(data: MeData): string {
  if (!data.user.pilot_statement.trim()) return "プロフィールの意味が最短で伝わるようになります。"
  if (data.pinned_channels.length === 0) return "よく使う領域を上に出して、ページの入口を固定します。"
  if (data.recent_flights.length === 0) return "保存・承認・AI 提案が時系列で残ります。"
  return "過去 1 年の積み上げと直近の動きを確認できます。"
}

function nextActionHref(data: MeData): string {
  if (!data.user.pilot_statement.trim()) return "/me/edit"
  if (data.pinned_channels.length === 0) return "/channels"
  if (data.recent_flights.length === 0) return "/memos"
  return "/me?tab=activity"
}
