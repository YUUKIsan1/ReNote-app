import { Pool, type PoolClient } from "pg";
import { accountContext } from "./bot-connections.ts";
import { DatabaseUnavailableError, WORKER_PG_POOL_OPTIONS } from "./db.ts";
import type { AuthenticatedSession, Env } from "./types.ts";

export async function withBotManagementDb<T>(
  env: Env,
  callback: (client: Pick<PoolClient, "query">) => Promise<T>,
): Promise<T> {
  if (!env.HYPERDRIVE_WRITER?.connectionString)
    throw new DatabaseUnavailableError();
  const pool = new Pool({
    connectionString: env.HYPERDRIVE_WRITER.connectionString,
    ...WORKER_PG_POOL_OPTIONS,
  });
  try {
    const client = await pool.connect();
    try {
      return await callback(client);
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}
export async function browserBotAccount(
  client: Pick<PoolClient, "query">,
  session: AuthenticatedSession,
): Promise<string> {
  await client.query("BEGIN");
  try {
    await client.query(
      "SET LOCAL statement_timeout='2000ms'; SET LOCAL lock_timeout='2000ms'",
    );
    const id = await accountContext(
      client,
      session.subject.toLowerCase(),
      true,
    );
    await client.query("COMMIT");
    return id;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}
export async function listBotConnections(
  client: Pick<PoolClient, "query">,
  session: AuthenticatedSession,
) {
  await client.query("BEGIN");
  try {
    await client.query(
      "SET LOCAL statement_timeout='2000ms'; SET LOCAL lock_timeout='2000ms'",
    );
    const userId = await accountContext(
      client,
      session.subject.toLowerCase(),
      true,
    );
    const result = await client.query(
      `SELECT id::text, client_id, client_name, redirect_host, scopes, authorized_at, expires_at, revoked_at,
      CASE WHEN revoked_at IS NOT NULL THEN 'revoked' WHEN expires_at <= clock_timestamp() THEN 'expired' ELSE 'active' END AS status
      FROM bot_connections WHERE user_id=$1::bigint AND supabase_subject=$2::uuid
      ORDER BY (revoked_at IS NULL AND expires_at > clock_timestamp()) DESC, authorized_at DESC, id DESC LIMIT 51`,
      [userId, session.subject],
    );
    await client.query("COMMIT");
    return {
      connections: result.rows.slice(0, 50),
      truncated: result.rows.length > 50,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}
