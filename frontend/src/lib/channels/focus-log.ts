import type { FocusLog, FocusSession } from "@/types/focus"

export function focusEstimate(session: Pick<FocusSession, "status" | "elapsed_seconds" | "planned_seconds">) {
  if (session.status === "paused") return "一時停止中"
  const remaining = session.planned_seconds - session.elapsed_seconds
  return remaining > 0 ? `残り ${Math.ceil(remaining / 60)}分` : "延長中"
}

export function focusLogText(log: Pick<FocusLog, "duration_seconds" | "intention">) {
  return `${Math.floor(log.duration_seconds / 60)}分集中完了${log.intention ? `：${log.intention}` : ""}`
}

export function channelTimeline<M extends { created_at: string }, L extends { ended_at: string }>(
  memos: M[], logs: L[],
) {
  return [
    ...memos.map(memo => ({ kind: "memo" as const, item: memo, time: Date.parse(memo.created_at) })),
    ...logs.map(log => ({ kind: "log" as const, item: log, time: Date.parse(log.ended_at) })),
  ].sort((a, b) => a.time - b.time)
}
