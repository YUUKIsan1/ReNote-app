import type { MeData } from "@/types/me"

export function AiBalanceBar({ data }: { data: MeData }) {
  return (
    <section className="rounded-xl border border-border-default bg-card p-5">
      <div>
        <h2 className="text-sm font-semibold text-text-primary">AI 委託バランス</h2>
        <p className="mt-1 text-xs text-text-muted">自分の判断と AI への委託を並べて見る</p>
      </div>
      <div className="mt-5 space-y-4">
        <BalanceRow label="You / 判断" percentage={data.ai_balance.you.percentage} value={data.ai_balance.you.value} tone="you" />
        <BalanceRow label="AI / 委託" percentage={data.ai_balance.ai.percentage} value={data.ai_balance.ai.value} tone="ai" />
      </div>
    </section>
  )
}

function BalanceRow({
  label,
  percentage,
  value,
  tone,
}: {
  label: string
  percentage: number
  value: number
  tone: "you" | "ai"
}) {
  return (
    <div className="grid grid-cols-[96px_minmax(0,1fr)_76px] items-center gap-3">
      <span className="text-xs font-semibold text-text-secondary">{label}</span>
      <span className="h-2 overflow-hidden rounded-full bg-primary">
        <span
          className={`block h-full rounded-full ${tone === "you" ? "bg-status-approved" : "bg-brand"}`}
          style={{ width: `${percentage}%` }}
        />
      </span>
      <span className="text-right text-xs text-text-muted">
        {percentage}% / {value}
      </span>
    </div>
  )
}
