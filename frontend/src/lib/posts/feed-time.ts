export function formatPostFeedTime(iso: string, nowMs = Date.now()): string {
  const then = new Date(iso).getTime()
  if (Number.isNaN(then)) return ""
  const delta = Math.max(0, nowMs - then)
  const minutes = Math.floor(delta / 60_000)
  if (minutes < 1) return "たった今"
  if (minutes < 60) return `${minutes}分前`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}時間前`
  const days = Math.floor(hours / 24)
  if (days < 7) return `${days}日前`
  return new Intl.DateTimeFormat("ja-JP", { month: "short", day: "numeric" }).format(new Date(iso))
}
