import type { PoolClient } from "pg";
import { createGoogleCalendarOAuthState, verifyGoogleCalendarOAuthState } from "./google-calendar-oauth-state.ts";
import { encryptIntegrationToken } from "./integration-token-codec.ts";

const AUTHORIZATION_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const USERINFO_URL = "https://www.googleapis.com/oauth2/v2/userinfo";
const SCOPE = "https://www.googleapis.com/auth/calendar.events";

type OAuthEnv = {
  FRONTEND_URLS?: string;
  SECRET_KEY_BASE?: string;
  GOOGLE_CALENDAR_CLIENT_ID?: string;
  GOOGLE_CALENDAR_CLIENT_SECRET?: string;
  GOOGLE_CALENDAR_OAUTH_REDIRECT_URI?: string;
};

type StartOptions = { now?: number; nonce?: Uint8Array };
type CallbackOptions = { now?: number; fetcher?: typeof fetch };

export class GoogleCalendarIntegrationError extends Error {}
export class GoogleCalendarExternalError extends Error {}

function required(value: string | undefined): string | undefined {
  return value?.trim() || undefined;
}

function configuration(env: OAuthEnv, includeClientSecret: boolean) {
  const secretKeyBase = required(env.SECRET_KEY_BASE);
  const clientId = required(env.GOOGLE_CALENDAR_CLIENT_ID);
  const clientSecret = required(env.GOOGLE_CALENDAR_CLIENT_SECRET);
  const redirectUri = required(env.GOOGLE_CALENDAR_OAUTH_REDIRECT_URI);
  if (!secretKeyBase || !clientId || !redirectUri || (includeClientSecret && !clientSecret)) {
    throw new GoogleCalendarIntegrationError("Google Calendar OAuth が未設定です");
  }
  if (env.FRONTEND_URLS && !env.FRONTEND_URLS.split(",").some(origin => redirectUri === origin.trim() + "/calendar/google/callback")) {
    throw new GoogleCalendarIntegrationError("Google カレンダーの接続先がこの環境と一致しません");
  }
  return { secretKeyBase, clientId, clientSecret, redirectUri };
}

export async function startGoogleCalendarOAuth(subject: string, env: OAuthEnv, options: StartOptions = {}) {
  const config = configuration(env, false);
  const state = await createGoogleCalendarOAuthState(subject, config.secretKeyBase, options);
  const query = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: "code",
    scope: SCOPE,
    access_type: "offline",
    include_granted_scopes: "true",
    prompt: "consent",
    state,
  });
  return { google_calendar_oauth: { authorization_url: `${AUTHORIZATION_URL}?${query}`, state } };
}

async function responseJson(response: Response): Promise<Record<string, unknown>> {
  try {
    const parsed: unknown = await response.json();
    return parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

async function exchangeCode(code: string, config: ReturnType<typeof configuration>, fetcher: typeof fetch) {
  let response: Response;
  try {
    response = await fetcher(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: config.clientId,
        client_secret: config.clientSecret!,
        redirect_uri: config.redirectUri,
        grant_type: "authorization_code",
      }).toString(),
    });
  } catch {
    throw new GoogleCalendarExternalError("Google token exchange failed");
  }
  const payload = await responseJson(response);
  if (!response.ok) {
    const detail = typeof payload.error_description === "string" ? payload.error_description
      : typeof payload.error === "string" ? payload.error : "token exchange failed";
    throw new GoogleCalendarExternalError(detail);
  }
  if (typeof payload.access_token !== "string" || payload.access_token.length === 0) {
    throw new GoogleCalendarExternalError("Google token 応答が不正です: access_token");
  }
  return payload as Record<string, unknown> & { access_token: string };
}

async function fetchProfile(accessToken: string, fetcher: typeof fetch): Promise<Record<string, unknown>> {
  try {
    const response = await fetcher(USERINFO_URL, { headers: { Authorization: `Bearer ${accessToken}` } });
    return response.ok ? responseJson(response) : {};
  } catch {
    return {};
  }
}

function isoWithoutMilliseconds(value: Date | null): string | null {
  return value?.toISOString().replace(/\.\d{3}Z$/, "Z") ?? null;
}

export async function completeGoogleCalendarOAuth(
  client: Pick<PoolClient, "query">,
  userId: string,
  subject: string,
  input: { code?: unknown; state?: unknown },
  env: OAuthEnv,
  options: CallbackOptions = {},
) {
  const code = typeof input.code === "string" ? input.code.trim() : "";
  const state = typeof input.state === "string" ? input.state.trim() : "";
  if (!code) throw new GoogleCalendarIntegrationError("OAuth code が空です");
  const config = configuration(env, true);
  try {
    await verifyGoogleCalendarOAuthState(state, subject, config.secretKeyBase, { now: options.now });
  } catch {
    throw new GoogleCalendarIntegrationError("OAuth state が無効です");
  }

  const fetcher = options.fetcher ?? fetch;
  const token = await exchangeCode(code, config, fetcher);
  const profile = await fetchProfile(token.access_token, fetcher);
  const refreshToken = typeof token.refresh_token === "string" && token.refresh_token.length > 0 ? token.refresh_token : null;
  const expiresIn = Number(token.expires_in);
  const now = options.now ?? Date.now();
  const expiresAt = Number.isFinite(expiresIn) && expiresIn > 0 ? new Date(now + Math.trunc(expiresIn * 1_000)) : null;
  const [accessCiphertext, refreshCiphertext] = await Promise.all([
    encryptIntegrationToken(token.access_token, config.secretKeyBase),
    refreshToken ? encryptIntegrationToken(refreshToken, config.secretKeyBase) : Promise.resolve(null),
  ]);
  const email = typeof profile.email === "string" ? profile.email : null;
  const googleId = typeof profile.id === "string" ? profile.id : null;
  const scope = typeof token.scope === "string" ? token.scope : null;

  await client.query(`INSERT INTO google_calendar_connections (
    user_id, access_token_ciphertext, refresh_token_ciphertext, token_expires_at,
    google_account_email, google_account_id, scope, last_sync_error, created_at, updated_at
  ) VALUES ($1::bigint, $2, $3, $4, $5, $6, $7, NULL, NOW(), NOW())
  ON CONFLICT (user_id) DO UPDATE SET
    access_token_ciphertext = EXCLUDED.access_token_ciphertext,
    refresh_token_ciphertext = COALESCE(EXCLUDED.refresh_token_ciphertext, google_calendar_connections.refresh_token_ciphertext),
    token_expires_at = EXCLUDED.token_expires_at,
    google_account_email = EXCLUDED.google_account_email,
    google_account_id = EXCLUDED.google_account_id,
    scope = EXCLUDED.scope, last_sync_error = NULL, updated_at = NOW()`,
  [userId, accessCiphertext, refreshCiphertext, expiresAt, email, googleId, scope]);

  return { google_calendar_connection: {
    connected: true,
    google_account_email: email,
    token_expires_at: isoWithoutMilliseconds(expiresAt),
    last_sync_error: null,
  } };
}
