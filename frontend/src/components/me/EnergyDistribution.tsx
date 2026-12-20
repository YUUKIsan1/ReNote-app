import { CHANNEL_COLOR_CLASSES } from "@/lib/channel-colors"
import type { MeChannelDistribution } from "@/types/me"

export function EnergyDistribution({ rows }: { rows: MeChannelDistribution[] }) {
  if (rows.length === 0) {
    return (
      <section className="rounded-xl border border-border-default bg-card p-6">
        <h2 className="text-sm font-semibold text-text-primary">Energy distribution</h2>
        <p className="mt-1 text-xs text-text-muted">領域ごとの活動比率</p>
        <p className="mt-3 text-sm text-text-muted">領域を作って分類しましょう</p>
      </section>
    )
  }

  return (
    <section className="rounded-xl border border-border-default bg-card p-5">
      <div>
        <h2 className="text-sm font-semibold text-text-primary">Energy distribution</h2>
        <p className="mt-1 text-xs text-text-muted">領域ごとの活動比率</p>
      </div>
      <div className="mt-5 space-y-3">
        {rows.map((row) => (
          <div className="grid grid-cols-[120px_minmax(0,1fr)_72px] items-center gap-3" key={`${row.slug ?? "uncategorized"}`}>
            <span className="truncate text-xs font-semibold text-text-secondary">#{row.name}</span>
            <span className="h-2 overflow-hidden rounded-full bg-primary">
              <span
                className={`block h-full rounded-full ${CHANNEL_COLOR_CLASSES[row.color].dot}`}
                style={{ width: `${row.percentage}%` }}
              />
            </span>
            <span className="text-right text-xs text-text-muted">{row.percentage}%</span>
          </div>
        ))}
      </div>
    </section>
  )
}
