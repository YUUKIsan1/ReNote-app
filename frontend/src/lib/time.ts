export function getRelativeTime(iso: string, now: Date = new Date()): string {
  const diffMs = now.getTime() - new Date(iso).getTime()
  const diffMin = Math.floor(diffMs / 60_000)
  if (diffMin < 1) return "たった今"
  if (diffMin < 60) return `${diffMin}分前`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) return `${diffHr}時間前`
  const diffDay = Math.floor(diffHr / 24)
  if (diffDay === 1) return "昨日"
  if (diffDay < 7) return `${diffDay}日前`
  const d = new Date(iso)
  return `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")}`
}

export type TimeBucket = "today" | "yesterday" | "this_week" | "earlier"

export function getTimeBucket(iso: string, now: Date = new Date()): TimeBucket {
  const target = new Date(iso)
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const startOfYesterday = new Date(startOfToday.getTime() - 86_400_000)
  const startOfThisWeek = new Date(startOfToday.getTime() - 6 * 86_400_000)
  if (target.getTime() >= startOfToday.getTime()) return "today"
  if (target.getTime() >= startOfYesterday.getTime()) return "yesterday"
  if (target.getTime() >= startOfThisWeek.getTime()) return "this_week"
  return "earlier"
}

export const TIME_BUCKET_LABEL: Record<TimeBucket, string> = {
  today: "今日",
  yesterday: "昨日",
  this_week: "今週",
  earlier: "それ以前",
}

export const TIME_BUCKET_ORDER: TimeBucket[] = ["today", "yesterday", "this_week", "earlier"]
