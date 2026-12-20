import type { Env } from "./types.ts";
export const BOT_REQUEST_TARGET_FETCH_INTERVAL_MS = 300_000;
export const BOT_REQUEST_RECOMMENDED_DUE_OFFSET_MS = 900_000;
const PERIOD_MS = 7 * 86400_000;
// Leave room for a minute-resolution picker to round up without exceeding max.
const MAX_OFFSET_MS = PERIOD_MS - 60_000;
export type BotDeadlinePolicy = { fetchIntervalMs: number; recommendedOffsetMs: number };
function offset(raw: string | undefined, fallback: number): number {
  const value = raw && /^\d+$/.test(raw) ? Number(raw) : NaN;
  return Number.isSafeInteger(value) && value > 0 && value <= MAX_OFFSET_MS ? value : fallback;
}
export function botDeadlinePolicy(env: Pick<Env, "BOT_REQUEST_TARGET_FETCH_INTERVAL_MS" | "BOT_REQUEST_RECOMMENDED_DUE_OFFSET_MS"> = {}): BotDeadlinePolicy {
  return {
    fetchIntervalMs: offset(env.BOT_REQUEST_TARGET_FETCH_INTERVAL_MS, BOT_REQUEST_TARGET_FETCH_INTERVAL_MS),
    recommendedOffsetMs: offset(env.BOT_REQUEST_RECOMMENDED_DUE_OFFSET_MS, BOT_REQUEST_RECOMMENDED_DUE_OFFSET_MS),
  };
}
export function botDeadlineWindow(canWake: boolean, policy = botDeadlinePolicy(), now = Date.now()) {
  const minimum = canWake ? 0 : policy.fetchIntervalMs;
  return {
    min_due_at: new Date(now + minimum).toISOString(),
    recommended_due_at: new Date(now + Math.max(minimum, policy.recommendedOffsetMs)).toISOString(),
    max_due_at: new Date(now + PERIOD_MS).toISOString(),
  };
}
