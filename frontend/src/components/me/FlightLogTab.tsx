import { ContributionHeatmap } from "@/components/me/ContributionHeatmap"
import { Timeline } from "@/components/me/Timeline"
import type { MeData } from "@/types/me"

export function FlightLogTab({ data }: { data: MeData }) {
  return (
    <div className="space-y-6">
      <ContributionHeatmap cells={data.heatmap} />
      <Timeline flights={data.timeline} />
    </div>
  )
}
