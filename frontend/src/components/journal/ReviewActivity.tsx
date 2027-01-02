import type { JournalReview } from "@/lib/api/journal-entries"

const weekdays = ["月", "火", "水", "木", "金", "土", "日"]

function activityColor(score: number) {
  if (score >= 0.75) return "bg-brand text-brand-foreground"
  if (score >= 0.4) return "bg-brand/35 text-text-primary"
  if (score > 0) return "bg-brand/15 text-text-primary"
  return "bg-secondary text-text-muted"
}

export function ReviewActivity({ review, disabled, onSelect }: {
  review: JournalReview
  disabled: boolean
  onSelect: (date: string) => void
}) {
  const monthly = review.period === "month"
  // All three series include every day, in calendar order. Normalize the two units separately.
  const maxTasks = Math.max(1, ...review.tasks.days.map(d => d.completed_count))
  const maxFocus = Math.max(1, ...review.focus.days.map(d => d.seconds))
  const offset = (new Date(review.from).getUTCDay() + 6) % 7
  return (
    <div className="mt-4 border-t border-border-default pt-4">
      <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-text-secondary">
        {monthly ? (
          <span className="inline-flex items-center gap-1">活動量　少
            {[0, 0.2, 0.5, 1].map(value => <span key={value} className={`size-3 rounded-sm ${activityColor(value)}`} />)}
            多
          </span>
        ) : <>
          <span className="inline-flex items-center gap-1"><span className="size-2 rounded-sm bg-brand" />完了（件）</span>
          <span className="inline-flex items-center gap-1"><span className="size-2 rounded-sm bg-status-pending" />集中（分）</span>
        </>}
        <span className="inline-flex items-center gap-1"><span className="size-1.5 rounded-full bg-text-secondary" />記録あり</span>
      </div>
      <div aria-hidden className="mb-1 grid grid-cols-7 text-center text-xs text-text-muted">
        {weekdays.map(day => <span key={day}>{day}</span>)}
      </div>
      <div className="grid grid-cols-7 gap-1" aria-label={monthly ? "月の記録状況" : "週の記録状況"}>
        {review.journal.days.map(({ date, entry_count }, index) => {
          const count = review.tasks.days[index].completed_count
          const seconds = review.focus.days[index].seconds
          const minutes = Math.floor(seconds / 60)
          const taskShare = count / maxTasks
          const focusShare = seconds / maxFocus
          const label = `${date}、記録${entry_count}件、完了${count}件、集中${minutes}分`
          return (
            <button key={date} type="button" aria-label={label} title={label} disabled={disabled}
              style={index === 0 ? { gridColumnStart: offset + 1 } : undefined}
              className={`flex min-h-11 min-w-0 flex-col items-center justify-center gap-1 rounded-lg text-xs tabular-nums hover:ring-1 hover:ring-brand focus-visible:ring-2 focus-visible:ring-brand ${monthly ? activityColor((taskShare + focusShare) / 2) : "text-text-primary hover:bg-hover"}`}
              onClick={() => onSelect(date)}>
              {!monthly && (
                <>
                  <span className="flex h-20 w-3 flex-col-reverse overflow-hidden rounded-full bg-secondary">
                    <span className="bg-brand" style={{ height: `${taskShare * 50}%` }} />
                    <span className="bg-status-pending" style={{ height: `${focusShare * 50}%` }} />
                  </span>
                  <span className="mt-1 max-w-full break-all text-brand-light">{count}</span>
                  <span className="mb-1 max-w-full break-all text-status-pending">{minutes}</span>
                </>
              )}
              <span>{Number(date.slice(-2))}</span>
              <span aria-hidden className={`size-1 rounded-full bg-current ${entry_count ? "" : "invisible"}`} />
            </button>
          )
        })}
      </div>
      <p className="mt-3 text-xs leading-5 text-text-muted">
        {monthly ? "完了件数と集中時間に応じて色が濃くなります。" : "棒の高さは完了件数と集中時間それぞれの週内の最大値を基準にしています。"}
        日付を選ぶと、その日の記録を開きます。
      </p>
    </div>
  )
}
