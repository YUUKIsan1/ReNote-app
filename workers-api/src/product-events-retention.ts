import { Pool } from "pg";
import { WORKER_PG_POOL_OPTIONS } from "./projects.ts";
import type { Env } from "./types.ts";

type ScheduledController = { scheduledTime: number };
type ExecutionContext = { waitUntil(promise: Promise<unknown>): void };
type RetentionRunner = (env: Env, now: Date) => Promise<RetentionResult>;
type RetentionResult = { deleted: number };
type RetentionLogger = {
  info(entry: { event: "product_events_retention.completed"; scheduled_at: string; deleted: number }): void;
  error(entry: { event: "product_events_retention.failed"; scheduled_at: string; error_type: string }): void;
};

export const PRODUCT_EVENTS_RETENTION_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

export async function pruneProductEvents(env: Env, now: Date): Promise<RetentionResult> {
  if (!env.HYPERDRIVE_WRITER?.connectionString) throw new Error("HYPERDRIVE_WRITER is required for scheduled jobs");
  const pool = new Pool({
    connectionString: env.HYPERDRIVE_WRITER.connectionString,
    ...WORKER_PG_POOL_OPTIONS,
    max: 1,
  });
  try {
    const client = await pool.connect();
    try {
      const cutoff = new Date(now.getTime() - PRODUCT_EVENTS_RETENTION_DAYS * DAY_MS);
      const result = await client.query(
        "SELECT public.prune_product_events($1::timestamptz) AS deleted",
        [cutoff.toISOString()],
      );
      return { deleted: Number(result.rows[0]?.deleted ?? 0) };
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}

export function scheduleProductEventsRetention(
  controller: ScheduledController,
  env: Env,
  ctx: ExecutionContext,
  runner: RetentionRunner = pruneProductEvents,
  logger: RetentionLogger = console,
): void {
  // The shared */5 cron ticks every 5 minutes; prune only on the UTC midnight
  // boundary so the delete runs once per day.
  if (controller.scheduledTime % DAY_MS !== 0) return;
  const scheduledAt = new Date(controller.scheduledTime).toISOString();
  ctx.waitUntil(
    runner(env, new Date(controller.scheduledTime))
      .then(({ deleted }) => {
        logger.info({
          event: "product_events_retention.completed",
          scheduled_at: scheduledAt,
          deleted,
        });
      })
      .catch((error: unknown) => {
        logger.error({
          event: "product_events_retention.failed",
          scheduled_at: scheduledAt,
          error_type: error instanceof Error ? "Error" : "UnknownError",
        });
        throw error;
      }),
  );
}
