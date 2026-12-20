import { Pool } from "pg";
import { WORKER_PG_POOL_OPTIONS } from "./projects.ts";
import type { Env } from "./types.ts";

type ScheduledController = { scheduledTime: number };
type ExecutionContext = { waitUntil(promise: Promise<unknown>): void };
type RetentionResult = {
  installed: boolean;
  deleted_requests: number;
  deleted_wakeups: number;
};
type RetentionRunner = (env: Env, now: Date) => Promise<RetentionResult>;
type RetentionLogger = {
  info(entry:
    | { event: "bot_requests_retention.completed"; scheduled_at: string; deleted_requests: number; deleted_wakeups: number }
    | { event: "bot_requests_retention.skipped"; scheduled_at: string; reason: "not_installed" }): void;
  error(entry: { event: "bot_requests_retention.failed"; scheduled_at: string; error_type: string }): void;
};

// Period after completion, cancellation, or the execution deadline. SQL also
// enforces a 30-day minimum; a policy change must update both with owner approval.
export const BOT_REQUEST_RETENTION_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

export async function pruneBotRequests(env: Env, now: Date): Promise<RetentionResult> {
  if (!env.HYPERDRIVE_WRITER?.connectionString) throw new Error("HYPERDRIVE_WRITER is required for scheduled jobs");
  const pool = new Pool({
    connectionString: env.HYPERDRIVE_WRITER.connectionString,
    ...WORKER_PG_POOL_OPTIONS,
    max: 1,
  });
  try {
    const client = await pool.connect();
    try {
      const present = await client.query(
        "SELECT to_regprocedure('public.prune_bot_requests(timestamptz)') IS NOT NULL AS present",
      );
      if (present.rows[0]?.present !== true) {
        return { installed: false, deleted_requests: 0, deleted_wakeups: 0 };
      }
      const cutoff = new Date(now.getTime() - BOT_REQUEST_RETENTION_DAYS * DAY_MS);
      const result = await client.query(
        "SELECT deleted_requests, deleted_wakeups FROM public.prune_bot_requests($1::timestamptz)",
        [cutoff.toISOString()],
      );
      return {
        installed: true,
        deleted_requests: Number(result.rows[0]?.deleted_requests ?? 0),
        deleted_wakeups: Number(result.rows[0]?.deleted_wakeups ?? 0),
      };
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}

export function scheduleBotRequestRetention(
  controller: ScheduledController,
  env: Env,
  ctx: ExecutionContext,
  runner: RetentionRunner = pruneBotRequests,
  logger: RetentionLogger = console,
): void {
  // The shared */5 cron ticks every 5 minutes; prune only on the UTC midnight
  // boundary so the delete runs once per day, same as product-events retention.
  if (controller.scheduledTime % DAY_MS !== 0) return;
  const scheduledAt = new Date(controller.scheduledTime).toISOString();
  ctx.waitUntil(
    runner(env, new Date(controller.scheduledTime))
      .then((result) => {
        if (!result.installed) {
          logger.info({
            event: "bot_requests_retention.skipped",
            scheduled_at: scheduledAt,
            reason: "not_installed",
          });
          return;
        }
        logger.info({
          event: "bot_requests_retention.completed",
          scheduled_at: scheduledAt,
          deleted_requests: result.deleted_requests,
          deleted_wakeups: result.deleted_wakeups,
        });
      })
      .catch((error: unknown) => {
        logger.error({
          event: "bot_requests_retention.failed",
          scheduled_at: scheduledAt,
          error_type: error instanceof Error ? "Error" : "UnknownError",
        });
        throw error;
      }),
  );
}
