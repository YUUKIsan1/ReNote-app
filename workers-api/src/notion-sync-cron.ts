import { Pool, type PoolClient } from "pg";
import { WORKER_PG_POOL_OPTIONS } from "./projects.ts";
import { syncNotion } from "./notion-sync.ts";
import type { Env } from "./types.ts";

type ScheduledController = { scheduledTime: number };
type ExecutionContext = { waitUntil(promise: Promise<unknown>): void };
type SweepRunner = (env: Env, now: Date) => Promise<NotionSyncSweepResult>;
type NotionSyncSweepResult = { connections: number; synced: number; failed: number };
type NotionSyncLogEntry = {
  event: "notion_sync_cron.completed" | "notion_sync_cron.failed";
  scheduled_at: string;
  connections?: number;
  synced?: number;
  failed?: number;
  error_type?: string;
};
type NotionSyncLogger = {
  info(entry: NotionSyncLogEntry): void;
  error(entry: NotionSyncLogEntry): void;
};

// Rails runs Integrations::Notion::SyncJob every 15 minutes; the shared */5
// trigger ticks more often, so the sweep only fires on 15-minute boundaries.
const SYNC_INTERVAL_MS = 15 * 60 * 1000;

export async function runNotionSyncSweep(
  env: Env,
  now: Date,
  fetcher?: typeof fetch,
): Promise<NotionSyncSweepResult> {
  if (!env.HYPERDRIVE_WRITER?.connectionString) throw new Error("HYPERDRIVE_WRITER is required for scheduled jobs");
  const pool = new Pool({
    connectionString: env.HYPERDRIVE_WRITER.connectionString,
    ...WORKER_PG_POOL_OPTIONS,
    max: 1,
  });
  try {
    const client = await pool.connect();
    try {
      return await sweepNotionConnections(client, env, now, fetcher);
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}

export async function sweepNotionConnections(
  client: Pick<PoolClient, "query">,
  env: Env,
  now: Date,
  fetcher?: typeof fetch,
): Promise<NotionSyncSweepResult> {
  const connections = await client.query(
    `SELECT user_id::text AS user_id FROM notion_connections
     WHERE sync_enabled = TRUE
       AND access_token_ciphertext IS NOT NULL
       AND database_id IS NOT NULL
     ORDER BY user_id`,
  );
  let synced = 0;
  let failed = 0;
  for (const connection of connections.rows) {
    try {
      await syncNotion(client, connection.user_id, env, { fetcher, now });
      synced += 1;
    } catch {
      // syncNotion already recorded last_sync_error; keep the sweep going.
      failed += 1;
    }
  }
  return { connections: connections.rows.length, synced, failed };
}

export function scheduleNotionSync(
  controller: ScheduledController,
  env: Env,
  ctx: ExecutionContext,
  runner: SweepRunner = runNotionSyncSweep,
  logger: NotionSyncLogger = console,
): void {
  const scheduledAt = new Date(controller.scheduledTime).toISOString();
  if (controller.scheduledTime % SYNC_INTERVAL_MS !== 0) {
    return;
  }
  const now = new Date(controller.scheduledTime);
  ctx.waitUntil(
    runner(env, now)
      .then(({ connections, synced, failed }) => {
        logger.info({
          event: "notion_sync_cron.completed",
          scheduled_at: scheduledAt,
          connections,
          synced,
          failed,
        });
      })
      .catch((error: unknown) => {
        logger.error({
          event: "notion_sync_cron.failed",
          scheduled_at: scheduledAt,
          error_type: error instanceof Error ? "Error" : "UnknownError",
        });
        throw error;
      }),
  );
}
