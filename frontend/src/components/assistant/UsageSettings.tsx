"use client"

import { useEffect, useState } from "react"
import { usageLabels, usageNotice, type UsageReport, type UsageTotals } from "../../../../shared/ai-usage.ts"
import { AssistantBoundary, type Session } from "./AppAI"

export function UsageSettings() {
  return <AssistantBoundary usageOnly>{(session) => <UsagePanel session={session} />}</AssistantBoundary>
}

function UsagePanel({ session: { online, request } }: { session: Session }) {
  const [revision, refresh] = useState(0)
  const [result, setResult] = useState<{ request: Session["request"]; revision: number; data: UsageReport | null }>()
  const data = result?.request === request && result.revision === revision ? result.data : undefined
  useEffect(() => {
    if (!online) return
    let current = true
    let timer: ReturnType<typeof setTimeout>
    void request<UsageReport>({ action: "usage" })
      .then((report) => {
        if (!current) return
        const remaining = Date.parse(report.reset) - Date.now()
        timer = setTimeout(() => refresh((n) => n + 1), Math.max(1000, Math.min(86400000, remaining)))
        setResult({ request, revision, data: report })
      })
      .catch(() => {
        if (current) setResult({ request, revision, data: null })
      })
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [request, revision, online])

  return (
    <section className="min-w-0 text-sm text-text-primary">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-bold">AIと依頼の利用量</h2>
        <button
          type="button"
          disabled={!online || data === undefined}
          className="min-h-11 px-2 text-xs font-medium text-brand disabled:text-text-muted"
          onClick={() => refresh((n) => n + 1)}
        >
          再読み込み
        </button>
      </div>
      {!online ? (
        <p role="status">オフラインのため、利用量を確認できません。</p>
      ) : data === undefined ? (
        <p role="status">利用量を確認中…</p>
      ) : !data ? (
        <p role="alert">利用量を取得できませんでした。</p>
      ) : (
        <Report key={revision} data={data} />
      )}
    </section>
  )
}

const format = new Intl.NumberFormat("ja-JP")
const size = (value: number) =>
  value < 1024 ? format.format(value) + " B" : format.format(Math.round(value / 1024)) + " KB"

function Totals({ name, totals }: { name: string; totals: UsageTotals }) {
  return (
    <div className="flex flex-wrap gap-x-3">
      <span>{name}</span>
      <span>入力 {size(totals.input_bytes)}</span>
      <span>出力 {size(totals.output_bytes)}</span>
      <span>処理時間 {format.format(totals.elapsed_ms)} ms</span>
    </div>
  )
}

function Report({ data: { items, day, since } }: { data: UsageReport }) {
  const columns = "grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(4rem,auto)_minmax(4rem,auto)] items-center gap-2"
  return (
    <div className="space-y-3">
      <p className="text-xs leading-5 text-text-secondary">
        日本時間の午前0時に上限がリセットされます。直近30日は今日を含む{since}〜{day}です。
      </p>
      {items.some((i) => i.today.count >= i.limit) && (
        <p role="status" className="rounded-lg bg-secondary p-3 leading-6">
          {usageNotice}
        </p>
      )}
      {items.every((i) => !i.last30.count) && <p role="status">直近30日の利用はありません。</p>}
      <div className="overflow-hidden rounded-xl border border-border-default bg-card px-3">
        <div className={columns + " py-3 text-xs text-text-secondary"}>
          <span>種類</span>
          <span className="text-right">今日</span>
          <span className="text-right">直近30日</span>
        </div>
        {items.map(({ kind, today, last30, limit }) => (
          <details key={kind} className="group border-t border-border-default">
            <summary
              className={
                columns +
                " min-h-12 cursor-pointer list-none py-2 text-[13px] hover:bg-hover [&::-webkit-details-marker]:hidden"
              }
            >
              <span className="flex items-center gap-1 font-medium">
                <span aria-hidden className="text-text-muted group-open:rotate-90">
                  ›
                </span>
                {usageLabels[kind]}
              </span>
              <span className="break-all text-right tabular-nums">{format.format(today.count)}回</span>
              <span className="break-all text-right tabular-nums">{format.format(last30.count)}回</span>
            </summary>
            <div className="space-y-2 pb-3 text-xs leading-5 text-text-secondary">
              <p>
                1日の上限 {format.format(limit)}回{today.count >= limit && "（上限に到達）"}
              </p>
              <Totals name="今日" totals={today} />
              <Totals name="直近30日" totals={last30} />
            </div>
          </details>
        ))}
      </div>
      <p className="text-xs leading-5 text-text-secondary">
        種類を選ぶと、上限とおおよその処理量を確認できます。上限を超えても、文字検索や規則による点検、依頼の保存は続けられます。
      </p>
    </div>
  )
}
