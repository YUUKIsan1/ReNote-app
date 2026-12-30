import { botClientName } from "./bot-client-display.ts";
import worker from "./index.ts";
import {
  botAuthorizationServer,
  botOAuthConfig,
  localBotVerifier,
} from "./bot-oauth-provider.ts";
import { mcpEnabled } from "./bot-controls.ts";
import { botManagementReady } from "./bot-management.ts";
import { availableBotScopes, BOT_CONTEXT_SCOPE, BOT_DOCUMENT_APPEND_SCOPE, BOT_DOCUMENT_READ_SCOPE, BOT_REQUEST_CREATE_SCOPE, BOT_REQUEST_SCOPE, BOT_SCOPES } from "./bot-auth.ts";
import { readTextBody } from "./http.ts";
import { logBotOAuthEvent } from "./bot-oauth-observation.ts";
import { AuthorizationError } from "@cloudflare/workers-oauth-provider";
import type { Env } from "./types.ts";
export { BotOAuthState } from "./bot-oauth-state.ts";
const oauthPaths = new Set([
  "/oauth/bot/authorize",
  "/oauth/bot/token",
  "/oauth/bot/register",
  "/.well-known/oauth-authorization-server",
  "/.well-known/oauth-protected-resource",
  "/.well-known/oauth-protected-resource/mcp",
]);
const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: {
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "x-frame-options": "DENY",
      "x-content-type-options": "nosniff",
    },
  });
async function oauthRequest(
  request: Request,
  env: Env,
  ctx: Parameters<ReturnType<typeof botAuthorizationServer>["fetch"]>[2],
): Promise<Response> {
  try {
    if (!mcpEnabled(env) || !botManagementReady(env)) return json({ error: "bot_disabled" }, 503);
    const config = botOAuthConfig(env);
    const url = new URL(request.url);
    if (
      url.origin !== config.issuer ||
      request.url.length > 8192 ||
      (request.headers.has("origin") &&
        request.headers.get("origin") !== config.issuer)
    )
      return json({ error: "invalid_request" }, 400);
    if (
      !(
        await env.BOT_OAUTH_RATE!.limit({
          key: `oauth:${request.headers.get("cf-connecting-ip") ?? "unknown"}`,
        })
      ).success
    )
      return json({ error: "rate_limited" }, 429);
    const raw = await readTextBody(request, 16384);
    if (raw instanceof Response) return raw;
    const bounded = request.body
      ? new Request(request, { body: raw })
      : request;
    const server = botAuthorizationServer(env);
    if (
      url.pathname === "/.well-known/oauth-protected-resource" ||
      url.pathname === "/.well-known/oauth-protected-resource/mcp"
    )
      return json({
        resource: config.resource,
        authorization_servers: [config.issuer],
        scopes_supported: availableBotScopes(env),
      });
    if (url.pathname === "/oauth/bot/authorize") {
      if (request.method !== "GET")
        return json({ error: "invalid_request" }, 400);
      if (
        [...url.searchParams.keys()].some(
          (k) => url.searchParams.getAll(k).length !== 1,
        )
      )
        return json({ error: "invalid_request" }, 400);
      if (url.searchParams.get("resource") !== config.resource)
        return json({ error: "invalid_target" }, 400);
      const oauth = server.getOAuthApi(env);
      const auth = await oauth.parseAuthRequest(request);
      if (
        auth.codeChallengeMethod !== "S256" ||
        !/^[\w-]{43}$/.test(auth.codeChallenge ?? "")
      )
        return json({ error: "invalid_request" }, 400);
      const offered = availableBotScopes(env);
      if (
        !auth.scope.length ||
        auth.scope.length > BOT_SCOPES.length ||
        auth.scope.some((s) => !BOT_SCOPES.includes(s as (typeof BOT_SCOPES)[number])) ||
        [BOT_REQUEST_SCOPE, BOT_DOCUMENT_READ_SCOPE, BOT_REQUEST_CREATE_SCOPE, BOT_DOCUMENT_APPEND_SCOPE, BOT_CONTEXT_SCOPE].some(scope => auth.scope.includes(scope) && !offered.includes(scope)) ||
        new Set(auth.scope).size !== auth.scope.length
      )
        return json({ error: "invalid_scope" }, 400);
      const details = await oauth.describeConsent(auth);
      const client = await oauth.lookupClient(auth.clientId);
      const id = crypto.randomUUID();
      const stored = await env
        .BOT_OAUTH_STATE!.get(env.BOT_OAUTH_STATE!.idFromName(`consent:${id}`))
        .fetch(
          new Request("https://internal/start", {
            method: "POST",
            body: JSON.stringify({
              id,
              request: auth,
              details: {
                clientId: details.clientId,
                clientName: details.clientName.slice(0, 200),
                clientDisplayName: botClientName(client?.clientName),
                clientDomain: details.clientDomain,
                redirectUri: details.redirectUri,
                redirectHost: details.redirectHost,
                redirectIsLoopback: details.redirectIsLoopback,
                scope: details.scope,
              },
            }),
          }),
        );
      if (!stored.ok) return json({ error: "temporarily_unavailable" }, 503);
      return new Response(null, {
        status: 302,
        headers: {
          location: `${config.frontend}/oauth/bot/consent?request=${id}`,
          "cache-control": "no-store",
          "referrer-policy": "no-referrer",
        },
      });
    }
    if (url.pathname === "/oauth/bot/token") {
      if (
        request.method !== "POST" ||
        url.search ||
        request.headers.get("content-type")?.split(";")[0].trim() !==
          "application/x-www-form-urlencoded"
      )
        return json({ error: "invalid_request" }, 400);
      const form = new URLSearchParams(raw);
      if ([...form.keys()].some((k) => form.getAll(k).length !== 1))
        return json({ error: "invalid_request" }, 400);
      // Provider token revocation uses the same endpoint. It never re-enables a SQL grant.
      if (form.has("token") && !form.has("grant_type"))
        return server.fetch(bounded, env, ctx);
      const type = form.get("grant_type");
      if (!["authorization_code", "refresh_token"].includes(type ?? ""))
        return json({ error: "unsupported_grant_type" }, 400);
      if (form.get("resource") !== config.resource)
        return json({ error: "invalid_target" }, 400);
      const credential = form.get(
        type === "authorization_code" ? "code" : "refresh_token",
      );
      if (!credential || credential.length > 4096)
        return json({ error: "invalid_grant" }, 400);
      const hash = Array.from(
        new Uint8Array(
          await crypto.subtle.digest(
            "SHA-256",
            new TextEncoder().encode(credential),
          ),
        ),
        (b) => b.toString(16).padStart(2, "0"),
      ).join("");
      return env
        .BOT_OAUTH_STATE!.get(env.BOT_OAUTH_STATE!.idFromName(`token:${hash}`))
        .fetch(bounded).then((response) => {
          logBotOAuthEvent(type === "refresh_token" ? "refresh_exchanged" : "authorization_code_exchanged", response.status);
          return response;
        });
    }
    return server.fetch(bounded, env, ctx);
  } catch (error) {
    return json(
      {
        error:
          error instanceof AuthorizationError ? error.code : "invalid_request",
      },
      400,
    );
  }
}
export default {
  ...worker,
  async fetch(
    request: Request,
    env: Env,
    ctx?: Parameters<typeof worker.fetch>[2],
  ): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (oauthPaths.has(path)) {
      const response = await oauthRequest(
        request,
        env,
        ctx as Parameters<
          ReturnType<typeof botAuthorizationServer>["fetch"]
        >[2],
      );
      const safe = new Response(response.body, response);
      safe.headers.set("cache-control", "no-store");
      safe.headers.set("referrer-policy", "no-referrer");
      safe.headers.set("x-frame-options", "DENY");
      return safe;
    }
    if (path === "/mcp" && botManagementReady(env)) {
      env = { ...env, BOT_AUTH: localBotVerifier(env) };
    }
    return worker.fetch(request, env, ctx);
  },
};
