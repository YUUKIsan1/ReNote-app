import type { PoolClient } from "pg";

const DISCONNECTED = {
  connected: false, sync_enabled: false, database_id: null, workspace_id: null,
  workspace_name: null, last_synced_at: null, last_sync_error: null,
};

export async function queryNotionConnection(client: PoolClient, userId: string) {
  const result = await client.query(`SELECT access_token_ciphertext IS NOT NULL AS connected,
    sync_enabled, database_id, workspace_id, workspace_name, last_synced_at, last_sync_error
    FROM notion_connections WHERE user_id = $1::bigint LIMIT 1`, [userId]);
  const row = result.rows[0];
  if (!row) return { notion_connection: { ...DISCONNECTED } };
  return { notion_connection: {
    connected: row.connected === true, sync_enabled: row.sync_enabled === true,
    database_id: row.database_id, workspace_id: row.workspace_id, workspace_name: row.workspace_name,
    last_synced_at: row.last_synced_at ? new Date(row.last_synced_at).toISOString().replace(/\.\d{3}Z$/, "Z") : null,
    last_sync_error: row.last_sync_error,
  } };
}

export async function disconnectNotionConnection(client: PoolClient, userId: string) {
  await client.query("BEGIN");
  try {
    await client.query(`UPDATE notion_connections SET access_token_ciphertext = NULL, workspace_id = NULL,
      workspace_name = NULL, database_id = NULL, sync_enabled = FALSE, last_sync_error = NULL, updated_at = NOW()
      WHERE user_id = $1::bigint`, [userId]);
    await client.query("COMMIT");
    return { notion_connection: { ...DISCONNECTED } };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}
