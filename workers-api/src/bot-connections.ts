import { botClientName, botRedirectHost } from "./bot-client-display.ts";
import { consumePasskeyProof, type PasskeyProof } from "./bot-passkey-db.ts";
import { Pool, type PoolClient } from "pg";
import { AuthenticationError } from "./auth.ts";
import { validBotScopes } from "./bot-auth.ts";
import { DatabaseUnavailableError, WORKER_PG_POOL_OPTIONS } from "./db.ts";
import type { AuthenticatedSession, BotScope, BotSession, Env, VerifiedBotToken } from "./types.ts";

type Client = Pick<PoolClient, "query">;
const DENIED = () => new AuthenticationError("Unauthorized");
const SUBJECT = "SELECT set_config('renote.bot_subject', $1, true)";
const ACTIVE_USER = `SELECT u.id::text FROM users u WHERE u.supabase_id = $1::uuid
  AND NOT EXISTS (SELECT 1 FROM withdrawn_users w WHERE w.supabase_id = u.supabase_id)
  AND NOT EXISTS (SELECT 1 FROM withdrawal_storage_cleanups c WHERE c.supabase_id = u.supabase_id)`;

/** Existing account only. No provisioning, including under re-registration or a stale credential. */
export async function accountContext(client: Client, subject: string, shared: boolean): Promise<string> {
  // Same lock order as withdrawal: storage-upload first, then account. No withdrawal refactor needed.
  await client.query("SELECT pg_advisory_xact_lock_shared(hashtextextended($1::text, 0))", [`storage-upload:${subject}`]);
  await client.query(shared ? "SELECT pg_advisory_xact_lock_shared(hashtext($1::text))" : "SELECT pg_advisory_xact_lock(hashtext($1::text))", [`account:${subject}`]);
  await client.query(SUBJECT, [subject]);
  const user = await client.query(ACTIVE_USER, [subject]);
  if (!user.rows[0]) throw DENIED();
  return user.rows[0].id as string;
}

export interface BotConnectionOptions { exclusive?: boolean }

/** The callback is already inside a transaction; never BEGIN/COMMIT or return the DB client from it. */
export async function useBotConnection<T>(client: Client, token: VerifiedBotToken, required: BotScope[],
  callback: (session: BotSession, client: Client) => Promise<T>, options: BotConnectionOptions = {}): Promise<T> {
  if (!validBotScopes(required) || !required.every(scope => token.scopes.includes(scope))) throw DENIED();
  try {
    await client.query("BEGIN; SET LOCAL statement_timeout = '2000ms'; SET LOCAL lock_timeout = '2000ms'");
    // Materialization orders the two locks as in accountContext. Keep the
    // authorization SELECT separate so it sees withdrawals committed while waiting.
    const accountLock = options.exclusive ? "pg_advisory_xact_lock" : "pg_advisory_xact_lock_shared";
    await client.query(`WITH storage AS MATERIALIZED (
        SELECT pg_advisory_xact_lock_shared(hashtextextended($1::text, 0))
      )
      SELECT ${accountLock}(hashtext($2::text)), set_config('renote.bot_subject',$3,true)
      FROM storage`, [`storage-upload:${token.subject}`, `account:${token.subject}`, token.subject]);
    const connection = await client.query(
      `SELECT c.user_id::text, c.scopes,
         set_config('renote.bot_request_actor','bot',true), set_config('renote.bot_connection_id',c.id::text,true),
         CASE WHEN 'context:read'=ANY($7::text[]) THEN
           to_regprocedure('public.context_document_visible(bigint,bigint)') IS NOT NULL END AS context_visibility
       FROM bot_connections c
       WHERE c.user_id=(${ACTIVE_USER})::bigint AND c.supabase_subject=$1::uuid
         AND c.id=$2::uuid AND c.client_id=$3 AND c.provider_grant_id=$4 AND c.consent_version=$5
         AND c.revoked_at IS NULL AND c.expires_at > clock_timestamp()
         AND to_timestamp($6) > clock_timestamp() AND c.scopes @> $7::text[] FOR SHARE OF c`,
      [token.subject, token.connectionId, token.clientId, token.providerGrantId,
        token.consentVersion, token.expiresAt, required]);
    const grant = connection.rows[0];
    if (!grant) throw DENIED();
    const scopes = token.scopes.filter(scope => grant.scopes.includes(scope));
    const result = await callback({ kind: "bot", userId: grant.user_id, subject: token.subject,
      connectionId: token.connectionId, scopes, expiresAt: token.expiresAt,
      contextVisibility: grant.context_visibility === true }, client);
    await client.query("COMMIT");
    return result;
  } catch (error) { await client.query("ROLLBACK"); throw error; }
}

export async function withBotConnection<T>(env: Env, token: VerifiedBotToken, required: BotScope[],
  callback: (session: BotSession, client: Client) => Promise<T>, options: BotConnectionOptions = {}): Promise<T> {
  if (!env.HYPERDRIVE_WRITER?.connectionString) throw new DatabaseUnavailableError();
  const pool = new Pool({ connectionString: env.HYPERDRIVE_WRITER.connectionString, ...WORKER_PG_POOL_OPTIONS });
  try {
    const client = await pool.connect();
    try { return await useBotConnection(client, token, required, callback, options); }
    finally { client.release(); }
  } catch (error) {
    if (error instanceof AuthenticationError) throw error;
    throw new DatabaseUnavailableError();
  } finally { await pool.end(); }
}

/** Same verified owner/client only. Never move saved requests or guess between multiple routes. */
async function inheritAssigneeRoute(client: Client, subject: string, userId: string, id: string, input: NewBotConnection): Promise<void> {
  if (!input.scopes.includes("bot_requests:read") || !input.scopes.some(scope => scope === "documents:draft:create" || scope === "tasks:status:update")) return;
  await client.query("SAVEPOINT bot_reconsent_assignee");
  try {
    await client.query("SELECT set_config('renote.bot_request_actor','browser',true)");
    const routes = await client.query(
      `SELECT r.slot, r.connection_id::text FROM bot_assignee_routes r
       JOIN bot_connections previous ON previous.id=r.connection_id
       WHERE r.user_id=$1::bigint AND previous.user_id=$1::bigint
         AND previous.supabase_subject=$2::uuid AND previous.client_id=$3 AND previous.id<>$4::uuid
       FOR UPDATE OF r`, [userId, subject, input.clientId, id],
    );
    if (routes.rows.length === 1) {
      const route = routes.rows[0];
      // Direct browser requests can be pending on this route without an assignee slot.
      const pending = await client.query(
        `SELECT 1 FROM bot_requests WHERE user_id=$1::bigint AND supabase_subject=$2::uuid
         AND (assignee_slot=$3 OR connection_id=$4::uuid) AND state='pending' AND expires_at>clock_timestamp() LIMIT 1`,
        [userId, subject, route.slot, route.connection_id],
      );
      if (!pending.rows.length) await client.query(
        `UPDATE bot_assignee_routes SET connection_id=$1::uuid
         WHERE user_id=$2::bigint AND slot=$3 AND connection_id=$4::uuid`,
        [id, userId, route.slot, route.connection_id],
      );
    }
    await client.query("RELEASE SAVEPOINT bot_reconsent_assignee");
  } catch (error) {
    if ((error as { code?: string }).code !== "42P01") throw error;
    await client.query("ROLLBACK TO SAVEPOINT bot_reconsent_assignee");
    await client.query("RELEASE SAVEPOINT bot_reconsent_assignee");
  }
}

export interface NewBotConnection { clientName?: string | null; redirectHost?: string | null; id?: string; expectedUserId?: string; clientId: string; providerGrantId: string; scopes: BotScope[]; expiresAt: Date; consentVersion?: number; passkeyProof: PasskeyProof }
export async function createBotConnection(client: Client, session: AuthenticatedSession, input: NewBotConnection): Promise<string> {
  if (!input.passkeyProof || session.kind !== "browser" || !validBotScopes(input.scopes) || !input.clientId.trim() || input.clientId.length > 2048 ||
      !input.providerGrantId.trim() || input.providerGrantId.length > 256 || !Number.isFinite(input.expiresAt.getTime()) ||
      input.expiresAt.getTime() <= Date.now() || input.expiresAt.getTime() > Date.now() + 90 * 86400000) throw DENIED();
  await client.query("BEGIN");
  try {
    const subject = session.subject.toLowerCase();
    const userId = await accountContext(client, subject, false);
    if (input.expectedUserId && userId !== input.expectedUserId) throw DENIED();
    await consumePasskeyProof(client,subject,userId,input.passkeyProof);
    const id = input.id ?? crypto.randomUUID();
    if (!/^[0-9a-f-]{36}$/.test(id)) throw DENIED();
    await client.query(`INSERT INTO bot_connections (id,user_id,supabase_subject,client_id,provider_grant_id,scopes,consent_version,expires_at,client_name,redirect_host)
      VALUES ($1::uuid,$2::bigint,$3::uuid,$4,$5,$6::text[],$7,$8::timestamptz,$9,$10)`,
    [id, userId, subject, input.clientId, input.providerGrantId, input.scopes, input.consentVersion ?? 1, input.expiresAt.toISOString(), botClientName(input.clientName), botRedirectHost(input.redirectHost)]);
    await inheritAssigneeRoute(client, subject, userId, id, input);
    await client.query("COMMIT");
    return id;
  } catch (error) { await client.query("ROLLBACK"); throw error; }
}

export async function revokeBotConnection(client: Client, session: AuthenticatedSession, id: string, expectedGrantId?: string): Promise<{ providerGrantId: string; changed: boolean } | null> {
  if (session.kind !== "browser") throw DENIED();
  await client.query("BEGIN");
  try {
    const subject = session.subject.toLowerCase();
    const userId = await accountContext(client, subject, false);
    const found = await client.query(`SELECT provider_grant_id FROM bot_connections WHERE id=$1::uuid AND user_id=$2::bigint AND supabase_subject=$3::uuid FOR UPDATE`, [id, userId, subject]);
    if (expectedGrantId && found.rows[0] && found.rows[0].provider_grant_id !== expectedGrantId) throw DENIED();
    const updated = await client.query(`UPDATE bot_connections SET revoked_at = clock_timestamp()
      WHERE id = $1::uuid AND user_id = $2::bigint AND supabase_subject = $3::uuid AND revoked_at IS NULL`, [id, userId, subject]);
    if (expectedGrantId && updated.rowCount) await client.query(
      `INSERT INTO bot_refresh_reuse_outbox(connection_id,actor_user_id) VALUES($1::uuid,$2::bigint)
       ON CONFLICT DO NOTHING`, [id,userId]);
    await client.query("COMMIT");
    return found.rows[0] ? { providerGrantId: found.rows[0].provider_grant_id as string, changed: Boolean(updated.rowCount) } : null;
  } catch (error) { await client.query("ROLLBACK"); throw error; }
}
