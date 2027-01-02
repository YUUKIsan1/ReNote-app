import { AuthenticationError, AuthenticationServiceUnavailableError } from "./auth.ts";
import { contextPacksEnabled, botWritesEnabled, mcpBotRequestsEnabled, mcpReadsEnabled, mcpDocumentReadsEnabled, mcpBotRequestCreateEnabled, mcpDocumentAppendEnabled } from "./bot-controls.ts";
import type { BotScope, Env, VerifiedBotToken } from "./types.ts";

export const BOT_READ_SCOPES = ["tasks:read", "resume:read"] as const;
export const BOT_WRITE_SCOPES = ["documents:draft:create", "tasks:status:update"] as const;
export const BOT_REQUEST_SCOPE = "bot_requests:read" as const;
export const BOT_REQUEST_CREATE_SCOPE = "bot_requests:create" as const;
export const BOT_DOCUMENT_READ_SCOPE = "documents:read" as const;
/** . Append only: sheet rows and draft Document sections. Never granted to existing connections automatically. */
export const BOT_DOCUMENT_APPEND_SCOPE = "documents:append" as const;
export const BOT_CONTEXT_SCOPE = "context:read" as const;
export const BOT_SCOPES: readonly BotScope[] = [...BOT_READ_SCOPES, ...BOT_WRITE_SCOPES, BOT_REQUEST_SCOPE, BOT_DOCUMENT_READ_SCOPE, BOT_REQUEST_CREATE_SCOPE, BOT_DOCUMENT_APPEND_SCOPE, BOT_CONTEXT_SCOPE];
export function availableBotScopes(env: Env): BotScope[] {
  return [
    ...(mcpReadsEnabled(env) ? BOT_READ_SCOPES : []),
    ...(mcpDocumentReadsEnabled(env) ? [BOT_DOCUMENT_READ_SCOPE] : []),
    ...(contextPacksEnabled(env) ? [BOT_CONTEXT_SCOPE] : []),
    ...(botWritesEnabled(env) ? BOT_WRITE_SCOPES : []),
    ...(mcpBotRequestsEnabled(env) ? [BOT_REQUEST_SCOPE] : []),
    ...(mcpBotRequestCreateEnabled(env) ? [BOT_REQUEST_CREATE_SCOPE] : []),
    ...(mcpDocumentAppendEnabled(env) ? [BOT_DOCUMENT_APPEND_SCOPE] : []),
  ];
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function validBotScopes(value: unknown): value is BotScope[] {
  return Array.isArray(value) && value.length > 0 && value.length <= BOT_SCOPES.length && new Set(value).size === value.length &&
    value.every(scope => BOT_SCOPES.includes(scope));
}

export function botCredential(request: Request): string {
  const token = request.headers.get("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1];
  // This ingress accepts only the OAuth provider's opaque credentials, never Supabase session JWTs.
  if (!token || token.length > 8192 || /^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) throw new AuthenticationError("Unauthorized");
  return token;
}

export async function authenticateBot(request: Request, env: Env): Promise<VerifiedBotToken> {
  const token = botCredential(request);
  let issuer: string;
  let resource: string;
  try {
    const origin = new URL(env.MCP_PUBLIC_ORIGIN ?? "");
    const auth = new URL(env.BOT_OAUTH_ISSUER ?? "");
    if (origin.origin !== env.MCP_PUBLIC_ORIGIN || origin.protocol !== "https:" || auth.protocol !== "https:" ||
        auth.username || auth.password || auth.search || auth.hash || !env.BOT_AUTH) throw new Error();
    issuer = env.BOT_OAUTH_ISSUER!;
    resource = origin.origin + "/mcp";
    if (new URL(request.url).origin !== origin.origin) throw new AuthenticationError("Unauthorized");
  } catch (error) {
    if (error instanceof AuthenticationError) throw error;
    throw new AuthenticationServiceUnavailableError("Bot authentication is unavailable");
  }
  let raw: unknown;
  try { raw = await env.BOT_AUTH!.verifyAccessToken(token, resource); }
  catch { throw new AuthenticationServiceUnavailableError("Bot authentication is unavailable"); }
  const value = raw as Partial<VerifiedBotToken> | null;
  if (!value || typeof value !== "object" || value.issuer !== issuer || value.resource !== resource ||
      typeof value.subject !== "string" || !UUID.test(value.subject) ||
      typeof value.connectionId !== "string" || !UUID.test(value.connectionId) ||
      typeof value.clientId !== "string" || !value.clientId.trim() || value.clientId.length > 2048 ||
      typeof value.providerGrantId !== "string" || !value.providerGrantId.trim() || value.providerGrantId.length > 256 ||
      !validBotScopes(value.scopes) || !Number.isSafeInteger(value.consentVersion) || value.consentVersion! < 1 ||
      !Number.isSafeInteger(value.expiresAt) || value.expiresAt! <= Date.now() / 1000) throw new AuthenticationError("Unauthorized");
  return { subject: value.subject.toLowerCase(), connectionId: value.connectionId.toLowerCase(),
    clientId: value.clientId, providerGrantId: value.providerGrantId, scopes: [...value.scopes], issuer, resource,
    consentVersion: value.consentVersion!, expiresAt: value.expiresAt! };
}
