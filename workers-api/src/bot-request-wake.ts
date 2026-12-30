import { botVisibility } from "./bot-visibility.ts";
import { inspectReferenceLines } from "../../shared/bot-references.ts";
import type { PoolClient } from "pg";
import type { withBotManagementDb } from "./bot-management-db.ts";
import { AuthenticationError } from "./auth.ts";
import { accountContext } from "./bot-connections.ts";
import { lookupWebhookAddresses, pilotWake, postBotRequestWake, type WakeCode, type WebhookLookup } from "./bot-request-webhook.ts";
import type { AuthenticatedSession, Env } from "./types.ts";

type Client = Pick<PoolClient, "query">;
type Attempt = "initial" | "retry";

async function withBrowser<T>(client: Client, session: AuthenticatedSession, fn: (userId: string) => Promise<T>): Promise<T> {
  if (session.kind !== "browser") throw new AuthenticationError("Unauthorized");
  await client.query("BEGIN");
  try {
    await client.query("SET LOCAL statement_timeout='2000ms'; SET LOCAL lock_timeout='2000ms'");
    const userId = await accountContext(client, session.subject.toLowerCase(), false);
    await client.query("SELECT set_config('renote.bot_request_actor','browser',true)");
    const result = await fn(userId);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

async function tableReady(client: Client): Promise<boolean> {
  const result = await client.query("SELECT to_regclass('public.bot_request_wakeups') IS NOT NULL AS present");
  return result.rows[0]?.present === true;
}

export const WAKE_STALE_AFTER_SQL = "interval '15 seconds'";
type Reservation = { reserved_at: string };
type WakeRow = { state: string; stale: boolean };

/** Reserve one wake. Saving again never sends, and a reservation is not an acceptance. */
async function claimBotRequestWake(client: Client, session: AuthenticatedSession, env: Env, requestId: string, attempt: Attempt): Promise<WakeCode | Reservation> {
  return withBrowser(client, session, async userId => {
    // A stored overnight request stays silent even after feature rollback. Older
    // installations may have the wake table but no conversation columns yet.
    const storage = await client.query(`SELECT to_regclass('public.bot_request_wakeups') IS NOT NULL AS present,
      EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid=to_regclass('public.bot_requests')
        AND attname='request_mode' AND NOT attisdropped) AS has_mode`);
    if (!storage.rows[0]?.present) return "unconfigured";
    const visible = await botVisibility(client);
    const request = await client.query(
      `SELECT r.connection_id::text, r.state, ${storage.rows[0].has_mode ? "r.request_mode" : "NULL::text AS request_mode"},
         r.instruction, (c.revoked_at IS NULL AND c.expires_at>clock_timestamp()) AS connection_open
       FROM bot_requests r JOIN bot_connections c ON c.id=r.connection_id
       WHERE r.id=$1::uuid AND r.user_id=$2::bigint AND r.supabase_subject=$3::uuid ${visible.request('r')}`,
      [requestId, userId, session.subject],
    );
    const row = request.rows[0];
    if (!row || row.request_mode === "overnight" || !pilotWake(env, session.subject, row.connection_id)) return "unconfigured";
    if (!row.connection_open) return "stopped";
    if (row.state !== "pending" || inspectReferenceLines(row.instruction ?? "").needsEdit) return "skipped";
    const readWake = () => client.query(
      `SELECT state, updated_at <= clock_timestamp() - ${WAKE_STALE_AFTER_SQL} AS stale
       FROM bot_request_wakeups WHERE request_id=$1::uuid AND user_id=$2::bigint`,
      [requestId, userId],
    );
    let current = (await readWake()).rows[0] as WakeRow | undefined;
    if (!current) {
      await client.query("SAVEPOINT bot_request_wake");
      try {
        const inserted = await client.query<Reservation>(
          `INSERT INTO bot_request_wakeups (request_id,user_id,supabase_subject,connection_id,state)
           VALUES ($1::uuid,$2::bigint,$3::uuid,$4::uuid,'reserved')
           RETURNING updated_at::text AS reserved_at`,
          [requestId, userId, session.subject, row.connection_id],
        );
        await client.query("RELEASE SAVEPOINT bot_request_wake");
        return inserted.rows[0] ?? "unknown";
      } catch (error) {
        await client.query("ROLLBACK TO SAVEPOINT bot_request_wake");
        await client.query("RELEASE SAVEPOINT bot_request_wake");
        if ((error as { code?: string }).code !== "23505") throw error;
        current = (await readWake()).rows[0] as WakeRow | undefined;
        if (!current) return "unknown";
      }
    }
    if (current.state === "accepted") return "skipped";
    if (current.state === "rejected" || current.state === "unknown") {
      if (attempt !== "retry") return current.state;
    } else if (current.state === "reserved") {
      if (!(attempt === "retry" && current.stale)) return current.stale ? "unknown" : "reserved";
    } else return "unknown";
    const updated = await client.query<Reservation>(
      `UPDATE bot_request_wakeups SET state='reserved', updated_at=clock_timestamp()
       WHERE request_id=$1::uuid AND user_id=$2::bigint AND state IN ('reserved','rejected','unknown')
       RETURNING updated_at::text AS reserved_at`,
      [requestId, userId],
    );
    return updated.rows[0] ?? "skipped";
  });
}

// Keep PostgreSQL's microseconds. A late delivery must never settle a newer reservation.
async function recordBotRequestWake(client: Client, session: AuthenticatedSession, requestId: string, reservation: Reservation, state: "accepted" | "rejected" | "unknown"): Promise<void> {
  await withBrowser(client, session, async userId => {
    if (!(await tableReady(client))) return;
    await client.query(
      `UPDATE bot_request_wakeups SET state=$4, updated_at=clock_timestamp()
       WHERE request_id=$1::uuid AND user_id=$2::bigint AND supabase_subject=$3::uuid AND state='reserved'
         AND updated_at=$5::timestamptz`,
      [requestId, userId, session.subject, state, reservation.reserved_at],
    );
  });
}

export type WakeContext = { waitUntil(promise: Promise<unknown>): void };

export async function notifySavedBotRequest(
  client: Client,
  session: AuthenticatedSession,
  env: Env,
  requestId: string,
  attempt: Attempt,
  fetchImpl: typeof fetch = fetch,
  lookup: WebhookLookup = lookupWebhookAddresses,
  background?: { ctx: WakeContext; db: typeof withBotManagementDb },
): Promise<WakeCode> {
  const claim = await claimBotRequestWake(client, session, env, requestId, attempt);
  if (typeof claim === "string") return claim;

  // The reservation has committed. A deferred delivery outlives the request's
  // client, so acquire a fresh one only when the result is ready to record.
  const deliver = async (): Promise<WakeCode> => {
    const outcome = await postBotRequestWake(env, fetchImpl, lookup);
    const record = (writer: Client) => recordBotRequestWake(writer, session, requestId, claim, outcome);
    try {
      if (background) await background.db(env, record);
      else await record(client);
    } catch {
      console.error("[bot-request-wake] result was not recorded");
      return "unknown";
    }
    return outcome;
  };

  if (!background) return deliver();
  background.ctx.waitUntil(deliver().catch(() => {
    console.error("[bot-request-wake] delivery failed");
  }));
  return "reserved";
}
