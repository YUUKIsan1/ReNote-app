import type { PoolClient } from "pg";
import { encryptIntegrationToken } from "./integration-token-codec.ts";
import { createNotionOAuthState, verifyNotionOAuthState } from "./notion-oauth-state.ts";

const AUTHORIZATION_URL = "https://api.notion.com/v1/oauth/authorize";
const TOKEN_URL = "https://api.notion.com/v1/oauth/token";

type OAuthEnv = {
  SECRET_KEY_BASE?: string;
  NOTION_CLIENT_ID?: string;
  NOTION_CLIENT_SECRET?: string;
  NOTION_OAUTH_REDIRECT_URI?: string;
};

type StartOptions = { now?: number; nonce?: Uint8Array };
type CallbackOptions = { now?: number; fetcher?: typeof fetch };

export class NotionIntegrationError extends Error {}
export class NotionExternalError extends Error {}

function required(value: string | undefined): string | undefined {
  return value?.trim() || undefined;
}

function configuration(env: OAuthEnv, includeClientSecret: boolean) {
  const secretKeyBase = required(env.SECRET_KEY_BASE);
  const clientId = required(env.NOTION_CLIENT_ID);
  const clientSecret = required(env.NOTION_CLIENT_SECRET);
  const redirectUri = required(env.NOTION_OAUTH_REDIRECT_URI);
  if (!secretKeyBase || !clientId || !redirectUri || (includeClientSecret && !clientSecret)) {
    throw new NotionIntegrationError("Notion OAuth が未設定です");
  }
  return { secretKeyBase, clientId, clientSecret, redirectUri };
}

export async function startNotionOAuth(subject: string, env: OAuthEnv, options: StartOptions = {}) {
  const config = configuration(env, false);
  const state = await createNotionOAuthState(subject, config.secretKeyBase, options);
  const query = new URLSearchParams({
    client_id: config.clientId,
    response_type: "code",
    owner: "user",
    redirect_uri: config.redirectUri,
    state,
  });
  return { notion_oauth: { authorization_url: `${AUTHORIZATION_URL}?${query}`, state } };
}

async function responseJson(response: Response): Promise<Record<string, unknown>> {
  try {
    const parsed: unknown = await response.json();
    return parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

function basicAuthorization(clientId: string, clientSecret: string): string {
  const bytes = new TextEncoder().encode(`${clientId}:${clientSecret}`);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `Basic ${btoa(binary)}`;
}

async function exchangeCode(code: string, config: ReturnType<typeof configuration>, fetcher: typeof fetch) {
  let response: Response;
  try {
    response = await fetcher(TOKEN_URL, {
      method: "POST",
      headers: {
        Authorization: basicAuthorization(config.clientId, config.clientSecret!),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ grant_type: "authorization_code", code, redirect_uri: config.redirectUri }),
    });
  } catch {
    throw new NotionExternalError("Notion token exchange failed");
  }
  const payload = await responseJson(response);
  if (!response.ok) {
    throw new NotionExternalError(typeof payload.message === "string" ? payload.message : "Notion token exchange failed");
  }
  if (typeof payload.access_token !== "string" || payload.access_token.length === 0) {
    throw new NotionExternalError("Notion token 応答が不正です: access_token");
  }
  return payload as Record<string, unknown> & { access_token: string };
}

function nullableString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function isoWithoutMilliseconds(value: unknown): string | null {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

export async function completeNotionOAuth(
  client: Pick<PoolClient, "query">,
  userId: string,
  subject: string,
  input: { code?: unknown; state?: unknown },
  env: OAuthEnv,
  options: CallbackOptions = {},
) {
  const code = typeof input.code === "string" ? input.code.trim() : "";
  const state = typeof input.state === "string" ? input.state.trim() : "";
  if (!code) throw new NotionIntegrationError("OAuth code が空です");
  const config = configuration(env, true);
  try {
    await verifyNotionOAuthState(state, subject, config.secretKeyBase, { now: options.now });
  } catch {
    throw new NotionIntegrationError("OAuth state が無効です");
  }

  const token = await exchangeCode(code, config, options.fetcher ?? fetch);
  const accessCiphertext = await encryptIntegrationToken(token.access_token, config.secretKeyBase);
  const workspaceId = nullableString(token.workspace_id);
  const workspaceName = nullableString(token.workspace_name);
  const result = await client.query(`INSERT INTO notion_connections (
    user_id, access_token_ciphertext, workspace_id, workspace_name, last_sync_error, created_at, updated_at
  ) VALUES ($1::bigint, $2, $3, $4, NULL, NOW(), NOW())
  ON CONFLICT (user_id) DO UPDATE SET
    access_token_ciphertext = EXCLUDED.access_token_ciphertext,
    workspace_id = EXCLUDED.workspace_id,
    workspace_name = EXCLUDED.workspace_name,
    last_sync_error = NULL,
    updated_at = NOW()
  RETURNING database_id, sync_enabled, last_synced_at`, [userId, accessCiphertext, workspaceId, workspaceName]);
  const connection = result.rows[0] ?? {};
  return { notion_connection: {
    connected: true,
    sync_enabled: connection.sync_enabled === true,
    database_id: nullableString(connection.database_id),
    workspace_id: workspaceId,
    workspace_name: workspaceName,
    last_synced_at: isoWithoutMilliseconds(connection.last_synced_at),
    last_sync_error: null,
  } };
}
