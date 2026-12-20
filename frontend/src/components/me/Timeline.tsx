import { RecentFlights } from "@/components/me/RecentFlights"
import type { MeFlight } from "@/types/me"

export function Timeline({ flights }: { flights: MeFlight[] }) {
  return (
    <RecentFlights
      flights={flights}
      title="Flight Log timeline"
      caption="期間内の操縦記録"
      countLabel={`${flights.length} 件`}
    />
  )
}
