import type { PoolClient } from "pg";
import type { Env } from "./types.ts";
import { decryptIntegrationToken, encryptIntegrationToken } from "./integration-token-codec.ts";

const API_BASE = "https://api.notion.com";
const NOTION_VERSION = "2022-06-28";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COMPACT_UUID = /^[0-9a-f]{32}$/i;

type ConnectionInput = { access_token?: unknown; database_id?: unknown; sync_enabled?: unknown };
type Options = { fetcher?: typeof fetch };
type ConnectionRow = Record<string, unknown>;

export class NotionConnectionValidationError extends Error {}
export class NotionConnectionExternalError extends Error {}

function secret(env: Env): string {
  const value = env.SECRET_KEY_BASE?.trim();
  if (!value) throw new NotionConnectionValidationError("SECRET_KEY_BASE is required");
  return value;
}

function normalizeDatabaseId(value: unknown): string | null {
  const normalized = String(value ?? "").trim();
  if (!normalized) return null;
  if (UUID.test(normalized)) return normalized.toLowerCase();
  const compact = normalized.replaceAll("-", "");
  if (!COMPACT_UUID.test(compact)) return normalized;
  return `${compact.slice(0, 8)}-${compact.slice(8, 12)}-${compact.slice(12, 16)}-${compact.slice(16, 20)}-${compact.slice(20)}`.toLowerCase();
}

function castBoolean(value: unknown): boolean {
  if (value === false || value == null) return false;
  if (typeof value === "string" && ["", "0", "f", "false", "off"].includes(value.toLowerCase())) return false;
  if (value === 0) return false;
  return true;
}

export async function notionRequest(token: string, path: string, fetcher: typeof fetch, init: RequestInit = {}): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetcher(`${API_BASE}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, "Notion-Version": NOTION_VERSION, ...(init.headers ?? {}) },
    });
  } catch {
    throw new NotionConnectionExternalError("Notion API request failed");
  }
  let payload: Record<string, unknown> = {};
  try {
    const parsed: unknown = await response.json();
    if (parsed && typeof parsed === "object") payload = parsed as Record<string, unknown>;
  } catch { /* Rails treats malformed error bodies as empty. */ }
  if (!response.ok) {
    const message = typeof payload.message === "string" ? payload.message : response.statusText;
    throw new NotionConnectionExternalError(`Notion API error (${response.status}): ${message}`);
  }
  return payload;
}

export async function verifyDatabase(token: string, databaseId: string, fetcher: typeof fetch): Promise<string> {
  try {
    await notionRequest(token, `/v1/databases/${encodeURIComponent(databaseId)}`, fetcher);
    return databaseId;
  } catch (error) {
    if (!(error instanceof NotionConnectionExternalError) || !error.message.includes("is a page, not a database")) throw error;
  }

  const page = await notionRequest(token, `/v1/pages/${encodeURIComponent(databaseId)}`, fetcher);
  const parent = page.parent && typeof page.parent === "object" ? page.parent as Record<string, unknown> : {};
  let resolved: string | undefined;
  if (parent.type === "database_id" && typeof parent.database_id === "string") resolved = parent.database_id;
  if (!resolved) {
    const ids: string[] = [];
    let cursor: string | undefined;
    do {
      const suffix = cursor ? `?start_cursor=${encodeURIComponent(cursor)}` : "";
      const blocks = await notionRequest(token, `/v1/blocks/${encodeURIComponent(databaseId)}/children${suffix}`, fetcher);
      for (const block of Array.isArray(blocks.results) ? blocks.results : []) {
        if (block && typeof block === "object") {
          const item = block as Record<string, unknown>;
          if (item.type === "child_database" && typeof item.id === "string") ids.push(item.id);
        }
      }
      cursor = blocks.has_more === true && typeof blocks.next_cursor === "string" ? blocks.next_cursor : undefined;
    } while (cursor);
    if (ids.length === 0) throw new NotionConnectionValidationError("指定 ID は Page です。Database 本体の ID を指定するか、Page 内に Database を 1 つだけ配置してください");
    if (ids.length > 1) throw new NotionConnectionValidationError("指定 Page に複数の Database があります。Database 本体の ID を直接指定してください");
    resolved = ids[0];
  }
  await notionRequest(token, `/v1/databases/${encodeURIComponent(resolved)}`, fetcher);
  return resolved;
}

function nullableString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function serialize(row: ConnectionRow, connected = true) {
  const date = row.last_synced_at == null ? null : new Date(String(row.last_synced_at));
  return { notion_connection: {
    connected,
    sync_enabled: row.sync_enabled === true,
    database_id: nullableString(row.database_id),
    workspace_id: nullableString(row.workspace_id),
    workspace_name: nullableString(row.workspace_name),
    last_synced_at: date && !Number.isNaN(date.getTime()) ? date.toISOString().replace(/\.\d{3}Z$/, "Z") : null,
    last_sync_error: nullableString(row.last_sync_error),
  } };
}

export async function connectNotion(
  client: Pick<PoolClient, "query">, userId: string, input: ConnectionInput, env: Env, options: Options = {},
) {
  const token = typeof input.access_token === "string" ? input.access_token.trim() : "";
  if (!token) throw new NotionConnectionValidationError("access_token を指定してください");
  const secretKeyBase = secret(env);
  const fetcher = options.fetcher ?? fetch;
  const me = await notionRequest(token, "/v1/users/me", fetcher);
  const rawWorkspace = me.bot && typeof me.bot === "object" ? (me.bot as Record<string, unknown>).owner : undefined;
  const owner = rawWorkspace && typeof rawWorkspace === "object" ? rawWorkspace as Record<string, unknown> : {};
  let databaseId: string | null = null;
  if (Object.hasOwn(input, "database_id")) {
    databaseId = normalizeDatabaseId(input.database_id);
    if (databaseId) databaseId = await verifyDatabase(token, databaseId, fetcher);
  }
  const syncEnabled = Object.hasOwn(input, "sync_enabled") ? castBoolean(input.sync_enabled) : false;
  const result = await client.query(`INSERT INTO notion_connections (
    user_id, access_token_ciphertext, workspace_id, workspace_name, database_id, sync_enabled, last_sync_error, created_at, updated_at
  ) VALUES ($1::bigint, $2, $3, $4, $5, $6, NULL, NOW(), NOW())
  ON CONFLICT (user_id) DO UPDATE SET
    access_token_ciphertext = EXCLUDED.access_token_ciphertext, workspace_id = EXCLUDED.workspace_id,
    workspace_name = EXCLUDED.workspace_name,
    database_id = CASE WHEN $7 THEN EXCLUDED.database_id ELSE notion_connections.database_id END,
    sync_enabled = CASE WHEN $8 THEN EXCLUDED.sync_enabled ELSE notion_connections.sync_enabled END,
    last_sync_error = NULL, updated_at = NOW()
  RETURNING database_id, sync_enabled, workspace_id, workspace_name, last_synced_at, last_sync_error`, [
    userId, await encryptIntegrationToken(token, secretKeyBase), nullableString(me.id),
    nullableString(owner.workspace_name) ?? nullableString(me.name), databaseId, syncEnabled,
    Object.hasOwn(input, "database_id"), Object.hasOwn(input, "sync_enabled"),
  ]);
  return serialize(result.rows[0] ?? { database_id: databaseId, sync_enabled: syncEnabled });
}

export async function updateNotionConnection(
  client: Pick<PoolClient, "query">, userId: string, input: ConnectionInput, env: Env, options: Options = {},
) {
  const selected = await client.query(`SELECT access_token_ciphertext, database_id, sync_enabled, workspace_id,
    workspace_name, last_synced_at, last_sync_error FROM notion_connections WHERE user_id = $1::bigint LIMIT 1`, [userId]);
  const current = selected.rows[0] as ConnectionRow | undefined;
  if (!current || !nullableString(current.access_token_ciphertext)) throw new NotionConnectionValidationError("Notion が未接続です");
  let databaseId = nullableString(current.database_id);
  if (Object.hasOwn(input, "database_id")) {
    databaseId = normalizeDatabaseId(input.database_id);
    if (databaseId) {
      const token = await decryptIntegrationToken(String(current.access_token_ciphertext), secret(env));
      databaseId = await verifyDatabase(token, databaseId, options.fetcher ?? fetch);
    }
  }
  const syncEnabled = Object.hasOwn(input, "sync_enabled") ? castBoolean(input.sync_enabled) : current.sync_enabled === true;
  const result = await client.query(`UPDATE notion_connections SET database_id = $2, sync_enabled = $3, updated_at = NOW()
    WHERE user_id = $1::bigint
    RETURNING database_id, sync_enabled, workspace_id, workspace_name, last_synced_at, last_sync_error`,
  [userId, databaseId, syncEnabled]);
  return serialize(result.rows[0] ?? { ...current, database_id: databaseId, sync_enabled: syncEnabled });
}
