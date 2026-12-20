import {
  OAuthAuthorizationServer,
  OAuthError,
} from "@cloudflare/workers-oauth-provider";
import { AuthenticationError } from "./auth.ts";
import { availableBotScopes, validBotScopes } from "./bot-auth.ts";
import { withBotConnection } from "./bot-connections.ts";
import type { Env, VerifiedBotToken } from "./types.ts";
import type { RefreshBinding } from "./bot-refresh-reuse.ts";

export function botOAuthConfig(env: Env) {
  const origin = new URL(env.MCP_PUBLIC_ORIGIN ?? "");
  const frontend = new URL(env.BOT_CONSENT_FRONTEND_ORIGIN ?? "");
  if (
    origin.origin !== env.MCP_PUBLIC_ORIGIN ||
    origin.protocol !== "https:" ||
    env.BOT_OAUTH_ISSUER !== origin.origin ||
    frontend.origin !== env.BOT_CONSENT_FRONTEND_ORIGIN ||
    frontend.protocol !== "https:" ||
    !(env.FRONTEND_URLS ?? "")
      .split(",")
      .map((s) => s.trim())
      .includes(frontend.origin)
  )
    throw new Error("Bot configuration unavailable");
  return {
    issuer: origin.origin,
    resource: origin.origin + "/mcp",
    frontend: frontend.origin,
  };
}
export interface BotGrantProps {
  subject: string;
  connectionId: string;
  consentVersion: number;
  authorizedAt: number;
  absoluteExpiry: number;
  providerGrantId?: string;
}
export function botAuthorizationServer(env: Env, validatedRefresh?: (binding: RefreshBinding) => void) {
  const config = botOAuthConfig(env);
  return new OAuthAuthorizationServer<Env>({
    issuer: config.issuer,
    resources: [config.resource],
    authorizeEndpoint: "/oauth/bot/authorize",
    tokenEndpoint: "/oauth/bot/token",
    clientRegistrationEndpoint: "/oauth/bot/register",
    scopesSupported: availableBotScopes(env),
    clientIdMetadataDocumentEnabled: true,
    accessTokenTTL: 600,
    refreshTokenTTL: 30 * 86400,
    refreshTokenIdleTTL: 30 * 86400,
    clientRegistrationTTL: 90 * 86400,
    clientRegistrationCallback: ({ clientMetadata }) => {
      if (
        !Array.isArray(clientMetadata.redirect_uris) ||
        !clientMetadata.redirect_uris.length ||
        clientMetadata.redirect_uris.length > 8 ||
        Object.values(clientMetadata).some(
          (v) => typeof v === "string" && v.length > 2048,
        ) ||
        (typeof clientMetadata.client_name === "string" &&
          clientMetadata.client_name.length > 200)
      )
        throw new Error("Invalid client");
    },
    tokenExchangeCallback: async (options) => {
      const props = options.props as BotGrantProps;
      const now = Date.now();
      if (
        !props ||
        props.connectionId !== options.userId ||
        !validBotScopes(options.requestedScope) ||
        !Number.isSafeInteger(props.absoluteExpiry) ||
        now + 60000 >= props.absoluteExpiry ||
        !Number.isSafeInteger(props.authorizedAt) ||
        (options.grantType === "authorization_code" &&
          now - props.authorizedAt >= 300000) ||
        !["authorization_code", "refresh_token"].includes(options.grantType)
      )
        throw new OAuthError("invalid_grant", {
          description: "Authorization is no longer valid",
        });
      const value: VerifiedBotToken = {
        ...props,
        issuer: config.issuer,
        resource: config.resource,
        providerGrantId: options.grantId,
        clientId: options.clientId,
        scopes: options.requestedScope,
        expiresAt: Math.floor(props.absoluteExpiry / 1000),
      };
      try {
        await withBotConnection(
          options.env,
          value,
          options.requestedScope,
          async () => undefined,
        );
      } catch (error) {
        if (error instanceof AuthenticationError)
          throw new OAuthError("invalid_grant", {
            description: "Authorization is no longer valid",
          });
        throw new OAuthError("temporarily_unavailable", {
          description: "Authorization is unavailable",
          statusCode: 503,
        });
      }
      if (options.grantType === "refresh_token") validatedRefresh?.({
        subject: props.subject,
        id: props.connectionId,
        expectedGrantId: options.grantId,
      });
      return {
        newProps: { ...props, providerGrantId: options.grantId },
        accessTokenTTL: Math.min(
          600,
          Math.floor((props.absoluteExpiry - now) / 1000),
        ),
        refreshTokenIdleTTL: Math.max(
          60,
          Math.min(30 * 86400, Math.floor((props.absoluteExpiry - now) / 1000)),
        ),
      };
    },
    onError: ({ code, status, headers }) =>
      Response.json(
        { error: code },
        { status, headers: { ...headers, "cache-control": "no-store" } },
      ),
  });
}
export function localBotVerifier(env: Env) {
  return {
    async verifyAccessToken(token: string, resource: string) {
      const config = botOAuthConfig(env);
      if (resource !== config.resource) return null;
      const verified = await botAuthorizationServer(
        env,
      ).validateToken<BotGrantProps>(resource, token, env);
      if (
        !verified ||
        verified.props.connectionId !== verified.userId ||
        !verified.props.providerGrantId ||
        Date.now() >= verified.props.absoluteExpiry
      )
        return null;
      return {
        subject: verified.props.subject,
        connectionId: verified.props.connectionId,
        clientId: verified.clientId,
        providerGrantId: verified.props.providerGrantId,
        consentVersion: verified.props.consentVersion,
        issuer: config.issuer,
        resource: verified.audience,
        scopes: verified.scope,
        expiresAt: verified.expiresAt,
      };
    },
  };
}
