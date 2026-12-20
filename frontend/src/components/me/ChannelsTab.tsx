import Link from "next/link"
import { ChannelBreakdownTable } from "@/components/me/ChannelBreakdownTable"
import { EnergyDistribution } from "@/components/me/EnergyDistribution"
import type { MeData } from "@/types/me"

export function ChannelsTab({ data }: { data: MeData }) {
  const hasOnlyUncategorized =
    data.channel_distribution.length === 1 && data.channel_distribution[0]?.slug === null

  return (
    <div className="space-y-6">
      {hasOnlyUncategorized && (
        <div className="rounded-xl border border-border-default bg-card p-5">
          <p className="text-sm text-text-muted">領域を作って分類しましょう</p>
          <Link href="/channels/new" className="mt-3 inline-flex text-xs font-semibold text-brand">
            チャンネルを作成
          </Link>
        </div>
      )}
      <EnergyDistribution rows={data.channel_distribution} />
      <ChannelBreakdownTable rows={data.channel_distribution} />
    </div>
  )
}
