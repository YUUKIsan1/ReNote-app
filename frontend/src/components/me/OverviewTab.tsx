import { AiBalanceBar } from "@/components/me/AiBalanceBar"
import { PinnedChannelsCard } from "@/components/me/PinnedChannelsCard"
import { RecentFlights } from "@/components/me/RecentFlights"
import type { MeData } from "@/types/me"

export function OverviewTab({ data }: { data: MeData }) {
  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
      <div className="space-y-6">
        <RecentFlights flights={data.recent_flights} />
        <AiBalanceBar data={data} />
      </div>
      <PinnedChannelsCard data={data} />
    </div>
  )
}
