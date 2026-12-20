import Link from "next/link"
import { ChannelBadge } from "@/components/channels/ChannelBadge"
import type { MeData } from "@/types/me"

export function PinnedChannelsCard({ data }: { data: MeData }) {
  return (
    <section className="rounded-xl border border-border-default bg-card p-5">
      <div className="mb-3 flex items-center justify-between">
        <div>
          <h2 className="text-sm font-semibold text-text-primary">Pinned channels</h2>
          <p className="mt-1 text-xs text-text-muted">自分のページに固定する領域</p>
        </div>
        <Link href="/channels" className="text-xs text-text-muted transition-colors hover:text-text-primary">
          Manage
        </Link>
      </div>
      {data.pinned_channels.length === 0 ? (
        <div className="rounded-lg border border-border-default bg-primary p-4">
          <p className="text-sm text-text-muted">よく使う領域をピン留めすると、ここに表示されます</p>
          <Link href="/channels" className="mt-3 inline-flex text-xs font-semibold text-brand">
            チャンネルを管理
          </Link>
        </div>
      ) : (
        <div className="space-y-2">
          {data.pinned_channels.map((channel) => (
            <Link
              href={`/channels/${channel.slug}`}
              className="flex items-center justify-between gap-3 rounded-lg border border-border-default bg-primary px-3 py-3 transition-colors hover:bg-hover/50"
              key={channel.id}
            >
              <ChannelBadge channel={channel} />
              <span className="text-xs text-text-muted">{channel.memo_count} 件</span>
            </Link>
          ))}
        </div>
      )}
    </section>
  )
}
