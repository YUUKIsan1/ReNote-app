import { calendarFeatures, withdrawCalendarShares } from "./calendar-sharing.ts";
import { Pool, type PoolClient } from "pg";
import { logUnhandledError, logUpstreamError } from "./log.ts";
import {
  AccountWithdrawnError, acquireAccountProvisionLock, DatabaseUnavailableError,
  insertProvisionedUser, isUniqueViolation, PROVISION_MAX_ATTEMPTS,
  RejoinRequiredError, UserNotProvisionedError, usernameBaseFor,
  usernameCandidate, WORKER_PG_POOL_OPTIONS,
} from "./projects.ts";
import type { AuthenticatedSession, Env } from "./types.ts";
import { deleteUserStorage, StorageCleanupError } from "./account-storage.ts";

type QueryClient = Pick<PoolClient, "query">;

const DEPENDENT_STATEMENTS = [
  // Preserve records owned by other users when their nullable parent belongs to this account.
  "UPDATE memos SET project_id = NULL WHERE project_id IN (SELECT id FROM projects WHERE user_id = $1::bigint)",
  "UPDATE tasks SET project_id = NULL, project_status_option_id = NULL WHERE project_id IN (SELECT id FROM projects WHERE user_id = $1::bigint)",
  "UPDATE tasks SET project_status_option_id = NULL WHERE project_status_option_id IN (SELECT id FROM project_status_options WHERE project_id IN (SELECT id FROM projects WHERE user_id = $1::bigint))",
  "UPDATE documents SET project_id = NULL WHERE project_id IN (SELECT id FROM projects WHERE user_id = $1::bigint)",
  "UPDATE focus_sessions SET channel_id = NULL WHERE channel_id IN (SELECT id FROM channels WHERE user_id = $1::bigint)",
  "UPDATE documents SET source_task_id = NULL WHERE source_task_id IN (SELECT id FROM tasks WHERE user_id = $1::bigint)",
  "UPDATE focus_sessions SET task_id = NULL WHERE task_id IN (SELECT id FROM tasks WHERE user_id = $1::bigint)",
  "UPDATE tasks SET source_memo_id = NULL, source_memo_text_redacted = false WHERE source_memo_id IN (SELECT id FROM memos WHERE user_id = $1::bigint)",
  // SECURITY DEFINER function keeps the writer role append-only on
  // product_events while still letting withdrawal delete the account's rows.
  "SELECT public.delete_product_events_for_user($1::bigint)",

  // Delete polymorphic and nested children before their parents.
  "DELETE FROM calendar_event_participants WHERE user_id = $1::bigint OR calendar_event_id IN (SELECT id FROM calendar_events WHERE user_id = $1::bigint)",
  "DELETE FROM calendar_events WHERE user_id = $1::bigint",
  "DELETE FROM memo_channels WHERE memo_id IN (SELECT id FROM memos WHERE user_id = $1::bigint) OR channel_id IN (SELECT id FROM channels WHERE user_id = $1::bigint)",
  "DELETE FROM channel_suggestion_rejections WHERE memo_id IN (SELECT id FROM memos WHERE user_id = $1::bigint) OR channel_id IN (SELECT id FROM channels WHERE user_id = $1::bigint)",
  "DELETE FROM memo_comments WHERE author_id = $1::bigint OR memo_id IN (SELECT id FROM memos WHERE user_id = $1::bigint)",
  "DELETE FROM memo_shares WHERE user_id = $1::bigint OR memo_id IN (SELECT id FROM memos WHERE user_id = $1::bigint)",
  "DELETE FROM task_status_events WHERE task_id IN (SELECT id FROM tasks WHERE user_id = $1::bigint)",
  "DELETE FROM project_invites WHERE created_by_id = $1::bigint OR project_id IN (SELECT id FROM projects WHERE user_id = $1::bigint)",
  "DELETE FROM project_memberships WHERE user_id = $1::bigint OR project_id IN (SELECT id FROM projects WHERE user_id = $1::bigint)",
  "DELETE FROM project_status_options WHERE project_id IN (SELECT id FROM projects WHERE user_id = $1::bigint)",
  "DELETE FROM channel_invites WHERE created_by_id = $1::bigint OR channel_id IN (SELECT id FROM channels WHERE user_id = $1::bigint)",
  "DELETE FROM channel_memberships WHERE user_id = $1::bigint OR channel_id IN (SELECT id FROM channels WHERE user_id = $1::bigint)",

  // Delete direct user dependents and then the owned root records.
  "DELETE FROM notifications WHERE user_id = $1::bigint",
  "DELETE FROM push_subscriptions WHERE user_id = $1::bigint",
  "DELETE FROM follows WHERE follower_id = $1::bigint OR followee_id = $1::bigint",
  "DELETE FROM google_calendar_connections WHERE user_id = $1::bigint",
  "DELETE FROM notion_connections WHERE user_id = $1::bigint",
  "DELETE FROM journal_entries WHERE user_id = $1::bigint",
  "DELETE FROM focus_sessions WHERE user_id = $1::bigint",
  "DELETE FROM calendar_lists WHERE user_id = $1::bigint",
  "DELETE FROM channels WHERE user_id = $1::bigint",
  "DELETE FROM documents WHERE user_id = $1::bigint",
  "DELETE FROM tasks WHERE user_id = $1::bigint",
  "DELETE FROM memos WHERE user_id = $1::bigint",
  "DELETE FROM projects WHERE user_id = $1::bigint",
] as const;

export async function deleteAccount(client: QueryClient, subject: string, email?: string | null, attemptId?: string): Promise<boolean> {
  await client.query("BEGIN");
  try {
    if (attemptId) {
      // review: DB 削除へ進めるのは、開始記録をいま持っている試行だけ。記録の行ロックを commit まで
      // 持つので、その間に別の試行が記録を引き継いだり解除したりできない。引き継がれていたら何も消さずに止まる。
      const owned = await client.query(
        "SELECT 1 FROM withdrawal_storage_cleanups WHERE supabase_id = $1::uuid AND attempt_id = $2::uuid FOR UPDATE",
        [subject, attemptId]);
      if (!owned.rows[0]) throw new WithdrawalInProgressError("Withdrawal attempt no longer owns the record");
    }
    // Serialize against concurrent provisioning for the same subject so a
    // users row can never be recreated after this transaction commits.
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1::text))", [`account:${subject}`]);
    // Tombstone first: a stale-but-valid JWT must not be able to provision
    // the account back once the row is gone. The email is kept so a re-login
    // under a fresh auth.users id (post auth deletion) is detected and routed
    // to the rejoin screen instead of silently provisioning a new account.
    await client.query(
      "INSERT INTO withdrawn_users (supabase_id, email) VALUES ($1::uuid, $2) ON CONFLICT (supabase_id) DO NOTHING",
      [subject, email?.trim() || null]);
    const user = await client.query("SELECT id::text FROM users WHERE supabase_id = $1::uuid LIMIT 1 FOR UPDATE", [subject]);
    if (!user.rows[0]) {
      await client.query("COMMIT");
      return false;
    }
    const userId = user.rows[0].id;
    await withdrawCalendarShares(client, String(userId));
    if ((await calendarFeatures(client)).registrations) {
      // Hosted events cascade on deletion, including registrations committed during withdrawal.
      await client.query("DELETE FROM calendar_event_registrations WHERE user_id=$1", [userId]);
    }
    for (const statement of DEPENDENT_STATEMENTS) await client.query(statement, [userId]);
    await client.query("DELETE FROM users WHERE id = $1::bigint", [userId]);
    await client.query("COMMIT");
    return true;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

export class AuthUserDeletionError extends Error {}

// / 退会の開始記録。Storage の advisory lock（public.storage_uploads_allowed() と同じキー）を
// 取ってから記録するので、commit 後のアップロードは RLS で拒否され、commit 前に判定を通ったものは
// この後の Storage 削除の一覧に必ず含まれる。
// 同じ subject の退会は 1 本ずつ（review）: 記録に試行 ID とリース期限を持たせ、期限内の別の試行が
// あれば WithdrawalInProgressError。期限切れ（解除に失敗した残り・auth 失敗で残った記録）は引き継ぐ。
export const WITHDRAWAL_LEASE_SECONDS = 15 * 60;
export class WithdrawalInProgressError extends Error {}

export async function markWithdrawalStarted(client: QueryClient, subject: string): Promise<string> {
  const attemptId = crypto.randomUUID();
  await client.query("BEGIN");
  try {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))", [`storage-upload:${subject}`]);
    const claimed = await client.query(
      `INSERT INTO withdrawal_storage_cleanups (supabase_id, attempt_id, lease_until)
         VALUES ($1::uuid, $2::uuid, clock_timestamp() + make_interval(secs => $3))
       ON CONFLICT (supabase_id) DO UPDATE
         SET attempt_id = EXCLUDED.attempt_id, lease_until = EXCLUDED.lease_until
         WHERE withdrawal_storage_cleanups.lease_until IS NULL OR withdrawal_storage_cleanups.lease_until < clock_timestamp()
       RETURNING attempt_id::text`,
      [subject, attemptId, WITHDRAWAL_LEASE_SECONDS]);
    await client.query("COMMIT");
    if (claimed.rows[0]?.attempt_id !== attemptId) throw new WithdrawalInProgressError("Withdrawal is already in progress");
    return attemptId;
  } catch (error) {
    if (!(error instanceof WithdrawalInProgressError)) await client.query("ROLLBACK");
    throw error;
  }
}

// auth 削除まで終わったら開始記録を消す（以後の書き込み拒否は withdrawn_users が引き継ぐ）。
export async function finishWithdrawal(client: QueryClient, subject: string): Promise<void> {
  await client.query("DELETE FROM withdrawal_storage_cleanups WHERE supabase_id = $1::uuid", [subject]);
}

// DB 削除の前に失敗した試行の解除。自分の試行 ID の記録で、かつ DB 削除が commit されていない
// （tombstone がない）ときだけ 1 文で消す。結果不明（COMMIT の応答喪失など）や別の試行の記録は残す。
async function liftWithdrawalBlock(client: QueryClient, subject: string, attemptId: string): Promise<void> {
  try {
    await client.query(
      `DELETE FROM withdrawal_storage_cleanups c
        WHERE c.supabase_id = $1::uuid AND c.attempt_id = $2::uuid
          AND NOT EXISTS (SELECT 1 FROM withdrawn_users w WHERE w.supabase_id = c.supabase_id)`,
      [subject, attemptId]);
  } catch (error) {
    logUnhandledError("withdrawal block lift", error);
  }
}

// 退会の一本道: 開始記録（以後アップロード不可）→ Storage → DB → auth → 記録を消す。
// - DB 削除の前に失敗（Storage 503 など）: 自分の記録を消してアップロードの拒否を解き、アカウントを元に戻す
//   。DB 削除が commit 済み／結果不明なら消さない（定期処理へ渡す）。解除の失敗はログだけ。
// - DB 削除の後に失敗（auth）: 記録を残して拒否を続ける。定期処理（withdrawal-storage-cleanup.ts）が
//   Storage → auth → 記録を消す、を再試行する。
export async function runWithdrawal(env: Env, client: QueryClient, subject: string, email?: string | null): Promise<void> {
  const attemptId = await markWithdrawalStarted(client, subject);
  try {
    await deleteUserStorage(env, subject);
    await deleteAccount(client, subject, email, attemptId);
  } catch (error) {
    await liftWithdrawalBlock(client, subject, attemptId);
    throw error;
  }
  await deleteAuthUser(env, subject);
  await finishWithdrawal(client, subject);
}

// Removes the Supabase auth user so the withdrawn account can no longer sign
// in and the email address is free for a fresh signup. 404 is treated as
// success so a retried withdrawal stays idempotent.
export async function deleteAuthUser(env: Env, subject: string): Promise<void> {
  const key = env.SUPABASE_SECRET_KEY?.trim() || env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  const base = env.SUPABASE_URL?.trim().replace(/\/+$/, "");
  if (!key || !base) {
    console.error("SUPABASE_SECRET_KEY (or legacy SUPABASE_SERVICE_ROLE_KEY) or SUPABASE_URL is not configured");
    throw new AuthUserDeletionError("Auth service is unavailable");
  }
  let response: Response;
  try {
    response = await fetch(`${base}/auth/v1/admin/users/${subject}`, {
      method: "DELETE",
      headers: { apikey: key, authorization: `Bearer ${key}` },
    });
  } catch (error) {
    logUnhandledError("auth user deletion", error);
    throw new AuthUserDeletionError(error instanceof Error ? error.message : "Auth service is unavailable");
  }
  if (!response.ok && response.status !== 404) {
    logUpstreamError("auth user deletion", response.status);
    throw new AuthUserDeletionError(`Auth user deletion failed with status ${response.status}`);
  }
}

export async function deleteAccountWithWriter(env: Env, subject: string, email?: string | null, providedClient?: QueryClient): Promise<void> {
  if (providedClient) {
    await runWithdrawal(env, providedClient, subject, email);
    return;
  }
  if (!env.HYPERDRIVE_WRITER?.connectionString) throw new DatabaseUnavailableError();
  const pool = new Pool({ connectionString: env.HYPERDRIVE_WRITER.connectionString, ...WORKER_PG_POOL_OPTIONS });
  try {
    const client = await pool.connect();
    try { await runWithdrawal(env, client, subject, email); }
    finally { client.release(); }
  } catch (error) {
    if (error instanceof StorageCleanupError || error instanceof AuthUserDeletionError || error instanceof WithdrawalInProgressError) throw error;
    logUnhandledError("account deletion", error);
    throw new DatabaseUnavailableError();
  } finally {
    await pool.end();
  }
}

// Explicit "create the account again" step for a withdrawn email. Clears the
// email marker via the SECURITY DEFINER function (the writer role stays
// append-only on withdrawn_users) and provisions a fresh users row — both in
// the same transaction so the marker is never released without an account
// behind it. The supabase_id tombstone of the old auth user stays in place,
// so a leftover token from before the withdrawal still cannot provision.
export async function rejoinAccount(client: QueryClient, session: AuthenticatedSession): Promise<void> {
  const email = session.claims.email?.trim();
  if (!email) throw new UserNotProvisionedError();
  const base = usernameBaseFor(session);
  for (let attempt = 0; attempt < PROVISION_MAX_ATTEMPTS; attempt += 1) {
    try {
      await client.query("BEGIN");
      await acquireAccountProvisionLock(client, session.subject);
      // A row that already exists means a retried rejoin or a concurrent
      // provision already finished — nothing left to release.
      const existing = await client.query(
        "SELECT id::text FROM users WHERE supabase_id = $1::uuid LIMIT 1", [session.subject]);
      if (existing.rows[0]) {
        await client.query("COMMIT");
        return;
      }
      // Reject a leftover token from the withdrawn auth user before any
      // mutation so a refused session can never release the email marker.
      const withdrawn = await client.query(
        "SELECT 1 FROM withdrawn_users WHERE supabase_id = $1::uuid LIMIT 1", [session.subject]);
      if (withdrawn.rows[0]) throw new AccountWithdrawnError();
      await insertProvisionedUser(client, session, usernameCandidate(base, attempt));
      await client.query("SELECT public.release_withdrawn_email($1::text)", [email]);
      await client.query("COMMIT");
      return;
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch { /* already outside tx */ }
      if (error instanceof AccountWithdrawnError
        || error instanceof RejoinRequiredError
        || error instanceof UserNotProvisionedError) throw error;
      if (isUniqueViolation(error) && attempt < PROVISION_MAX_ATTEMPTS - 1) continue;
      throw error;
    }
  }
  throw new UserNotProvisionedError();
}

export async function rejoinAccountWithWriter(env: Env, session: AuthenticatedSession): Promise<void> {
  if (!env.HYPERDRIVE_WRITER?.connectionString) throw new DatabaseUnavailableError();
  const pool = new Pool({ connectionString: env.HYPERDRIVE_WRITER.connectionString, ...WORKER_PG_POOL_OPTIONS });
  try {
    const client = await pool.connect();
    try { await rejoinAccount(client, session); }
    finally { client.release(); }
  } catch (error) {
    if (error instanceof AccountWithdrawnError
      || error instanceof RejoinRequiredError
      || error instanceof UserNotProvisionedError) throw error;
    logUnhandledError("account rejoin", error);
    throw new DatabaseUnavailableError();
  } finally { await pool.end(); }
}
