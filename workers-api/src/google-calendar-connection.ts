import type { PoolClient } from "pg";

const DISCONNECTED = {
  connected: false,
  google_account_email: null,
  token_expires_at: null,
  scope: null,
  last_sync_error: null,
};

export async function queryGoogleCalendarConnection(client: PoolClient, userId: string) {
  const result = await client.query(`SELECT
    (NULLIF(access_token_ciphertext, '') IS NOT NULL OR NULLIF(refresh_token_ciphertext, '') IS NOT NULL) AS connected,
    google_account_email, token_expires_at, scope, last_sync_error
    FROM google_calendar_connections WHERE user_id = $1::bigint LIMIT 1`, [userId]);
  const row = result.rows[0];
  if (!row) return { google_calendar_connection: { ...DISCONNECTED } };
  return { google_calendar_connection: {
    connected: row.connected === true,
    google_account_email: row.google_account_email,
    token_expires_at: row.token_expires_at
      ? new Date(row.token_expires_at).toISOString().replace(/\.\d{3}Z$/, "Z")
      : null,
    scope: row.scope ?? null,
    last_sync_error: row.last_sync_error,
  } };
}

export async function disconnectGoogleCalendarConnection(client: PoolClient, userId: string) {
  await client.query("BEGIN");
  try {
    await client.query(`UPDATE google_calendar_connections SET
      access_token_ciphertext = NULL, refresh_token_ciphertext = NULL, token_expires_at = NULL,
      google_account_email = NULL, google_account_id = NULL, scope = NULL, last_sync_error = NULL,
      updated_at = NOW() WHERE user_id = $1::bigint`, [userId]);
    await client.query("COMMIT");
    return { google_calendar_connection: { ...DISCONNECTED } };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}
