import type { MeHeatmapCell } from "@/types/me"

export function ContributionHeatmap({ cells }: { cells: MeHeatmapCell[] }) {
  const total = cells.reduce((sum, cell) => sum + cell.judgment_count + cell.delegation_count + cell.memo_count, 0)

  return (
    <section className="rounded-xl border border-border-default bg-card p-5">
      <div className="mb-4 flex items-center justify-between gap-4">
        <div>
          <h2 className="text-sm font-semibold text-text-primary">Flight heatmap</h2>
          <p className="mt-1 text-xs text-text-muted">判断・委託・保存の積み上げ</p>
        </div>
        <span className="text-xs text-text-muted">過去1年 {total} 件</span>
      </div>
      <div className="overflow-x-auto pb-2">
        <div className="grid w-max grid-flow-col grid-rows-7 gap-1">
          {cells.map((cell) => (
            <span
              className={`h-3 w-3 rounded-sm ${toneFor(cell)}`}
              key={cell.date}
              title={`${cell.date} — 判断 ${cell.judgment_count}、委託 ${cell.delegation_count}、保存 ${cell.memo_count}`}
            />
          ))}
        </div>
      </div>
      {total === 0 && (
        <p className="mt-4 text-xs text-text-muted">過去 12 か月に操縦記録がありません</p>
      )}
    </section>
  )
}

function toneFor(cell: MeHeatmapCell): string {
  const count = cell.judgment_count * 3 + cell.delegation_count * 2 + cell.memo_count
  if (count >= 6) return "bg-brand"
  if (count >= 3) return "bg-brand/50"
  if (count >= 1) return "bg-brand/25"
  return "bg-hover"
}
