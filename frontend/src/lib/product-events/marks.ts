// Client-side revisit dedup marks. Pure functions (no browser or @/ imports)
// so node --test can exercise them directly.

// Same-day re-views under this window are noise; a later same-day revisit is a
// real re-visit that First-resume detection depends on.
export const REVISIT_MIN_INTERVAL_MS = 6 * 60 * 60 * 1000

export function localDayKey(now: Date): string {
  const month = String(now.getMonth() + 1).padStart(2, "0")
  const day = String(now.getDate()).padStart(2, "0")
  return `${now.getFullYear()}-${month}-${day}`
}

// marks maps markKey ("<account>:<project>") to the last emitted timestamp.
// A revisit is emitted when it is the first ever, falls on a new local day, or
// comes >= REVISIT_MIN_INTERVAL_MS after the previous same-day emit.
export function shouldSendRevisit(
  marks: Record<string, string>,
  markKey: string,
  now: Date,
): boolean {
  const previous = marks[markKey]
  const prevMs = previous ? Date.parse(previous) : Number.NaN
  if (Number.isNaN(prevMs)) return true
  if (localDayKey(new Date(prevMs)) !== localDayKey(now)) return true
  return now.getTime() - prevMs >= REVISIT_MIN_INTERVAL_MS
}

export function markRevisitSent(
  marks: Record<string, string>,
  markKey: string,
  occurredAt: Date,
): Record<string, string> {
  const day = localDayKey(occurredAt)
  const next: Record<string, string> = {}
  for (const [key, ts] of Object.entries(marks)) {
    const ms = Date.parse(ts)
    if (!Number.isNaN(ms) && localDayKey(new Date(ms)) === day) next[key] = ts
  }
  next[markKey] = occurredAt.toISOString()
  return next
}
