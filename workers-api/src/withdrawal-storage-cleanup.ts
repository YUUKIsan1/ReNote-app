import { Pool, type PoolClient } from "pg";
import { deleteUserStorage } from "./account-storage.ts";
import { deleteAuthUser, finishWithdrawal } from "./account-writes.ts";
import { logUnhandledError } from "./log.ts";
import { WORKER_PG_POOL_OPTIONS } from "./projects.ts";
import type { Env } from "./types.ts";

// / 退会の後半（Storage → auth → 記録を消す）の最小限の再試行。
// 対象は「開始記録が残っていて、DB 側はすでに退会済み（withdrawn_users あり）」の subject だけ。
// DB 削除前に止まった退会は、アカウントが残っているので画面から再退会してもらう（ここでは触らない）。
// 開始記録がある間は Storage への書き込みが RLS で拒否されるので、待ち時間の判定は要らない。
const BATCH = 20;

type QueryClient = Pick<PoolClient, "query">;
type Remover = (env: Env, subject: string) => Promise<unknown>;
type ScheduledController = { scheduledTime: number };
type ExecutionContext = { waitUntil(promise: Promise<unknown>): void };

export type CleanupResult = { finished: number; failed: number };

export async function runWithdrawalStorageCleanup(
  client: QueryClient, env: Env, now: Date,
  removeStorage: Remover = deleteUserStorage, removeAuth: Remover = deleteAuthUser,
): Promise<CleanupResult> {
  const { rows } = await client.query(
    `SELECT c.supabase_id::text AS subject FROM withdrawal_storage_cleanups c
      WHERE EXISTS (SELECT 1 FROM withdrawn_users w WHERE w.supabase_id = c.supabase_id)
      ORDER BY c.last_attempt_at NULLS FIRST, c.withdrawn_at LIMIT $1`,
    [BATCH]);
  const result: CleanupResult = { finished: 0, failed: 0 };
  for (const row of rows) {
    const subject = String(row.subject);
    try {
      await removeStorage(env, subject);
      await removeAuth(env, subject);
      await finishWithdrawal(client, subject);
      result.finished += 1;
    } catch (error) {
      logUnhandledError("withdrawal cleanup", error);
      await client.query(
        "UPDATE withdrawal_storage_cleanups SET attempts = attempts + 1, last_attempt_at = $2::timestamptz WHERE supabase_id = $1::uuid",
        [subject, now.toISOString()]);
      result.failed += 1;
    }
  }
  return result;
}

export async function cleanupWithdrawnStorage(env: Env, now: Date): Promise<CleanupResult> {
  if (!env.HYPERDRIVE_WRITER?.connectionString) throw new Error("HYPERDRIVE_WRITER is required for scheduled jobs");
  const pool = new Pool({ connectionString: env.HYPERDRIVE_WRITER.connectionString, ...WORKER_PG_POOL_OPTIONS, max: 1 });
  try {
    const client = await pool.connect();
    try { return await runWithdrawalStorageCleanup(client, env, now); }
    finally { client.release(); }
  } finally {
    await pool.end();
  }
}

export function scheduleWithdrawalStorageCleanup(
  controller: ScheduledController, env: Env, ctx: ExecutionContext,
  runner: (env: Env, now: Date) => Promise<CleanupResult> = cleanupWithdrawnStorage,
): void {
  ctx.waitUntil(runner(env, new Date(controller.scheduledTime))
    .catch((error: unknown) => logUnhandledError("withdrawal cleanup", error)));
}
