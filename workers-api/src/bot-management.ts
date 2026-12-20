import {
  withConsentStage,
  consentFailureDetails,
  logConsentFailure,
} from "./bot-consent-failure.ts";
import {
  authenticate,
  AuthenticationError,
  AuthenticationServiceUnavailableError,
} from "./auth.ts";
import {
  browserBotAccount,
  listBotConnections,
  withBotManagementDb,
} from "./bot-management-db.ts";
import { mcpEnabled } from "./bot-controls.ts";
import { readBotOAuthClientHints } from "./bot-oauth-observation.ts";
import { readJsonBody } from "./http.ts";
import type { Env } from "./types.ts";
export const BOT_MANAGEMENT_PATH =
  /^\/api\/v1\/bot\/(?:connections(?:\/[0-9a-f-]{36}\/revoke)?|consents\/[0-9a-f-]{36}\/(?:prepare|passkey|decision)|passkeys(?:\/(?:registration\/(?:start|authorize|finish)|removal\/(?:start|finish)))?)$/;
export function botManagementReady(env: Env): boolean {
  return (
    env.BOT_OAUTH_ENABLED === "true" &&
    Boolean(env.OAUTH_KV && env.BOT_OAUTH_STATE && env.BOT_OAUTH_RATE)
  );
}
const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "cache-control": "no-store", "referrer-policy": "no-referrer" },
  });
export async function handleBotManagement(
  request: Request,
  env: Env,
): Promise<Response> {
  try {
    const session = await authenticate(request, env); // Never cookies or delegated Bot tokens.
    if (!botManagementReady(env))
      return json(
        { error: { code: "bot_disabled", message: "Bot接続は準備中です。" } },
        503,
      );
    if (
      !(await env.BOT_OAUTH_RATE!.limit({ key: `browser:${session.subject}` }))
        .success
    )
      return json(
        {
          error: {
            code: "rate_limited",
            message: "時間をおいて再試行してください。",
          },
        },
        429,
      );
    const url = new URL(request.url);
    if (
      request.method === "GET" &&
      url.pathname === "/api/v1/bot/connections" &&
      !url.search
    ) {
      return json(
        await withBotManagementDb(env, (c) => listBotConnections(c, session)),
      );
    }
    if (url.pathname.includes("/consents/") && !mcpEnabled(env))
      return json(
        { error: { code: "bot_disabled", message: "Bot接続は停止中です。" } },
        503,
      );
    if (
      request.method === "GET" &&
      url.pathname === "/api/v1/bot/passkeys" &&
      !url.search
    ) {
      return env
        .BOT_OAUTH_STATE!.get(
          env.BOT_OAUTH_STATE!.idFromName(
            `passkeys:${session.subject.toLowerCase()}`,
          ),
        )
        .fetch(
          new Request("https://internal/passkeys", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              operation: "list",
              session: { ...session, claims: {} },
              body: {},
            }),
          }),
        );
    }
    const origin = request.headers.get("origin");
    if (
      !origin ||
      !(env.FRONTEND_URLS ?? "")
        .split(",")
        .map((s) => s.trim())
        .includes(origin)
    )
      return json(
        {
          error: {
            code: "invalid_origin",
            message: "接続元を確認できません。",
          },
        },
        403,
      );
    if (
      request.method !== "POST" ||
      url.search ||
      request.headers.get("content-type")?.split(";")[0].trim() !==
        "application/json"
    )
      return json(
        {
          error: { code: "invalid_request", message: "リクエストが無効です。" },
        },
        400,
      );
    const body = await readJsonBody(
      request,
      url.pathname.includes("/passkeys/") ||
        url.pathname.endsWith("/passkey") ||
        url.pathname.endsWith("/decision")
        ? 16384
        : 4096,
    );
    if (body instanceof Response) {
      const result = new Response(body.body, body);
      result.headers.set("cache-control", "no-store");
      result.headers.set("referrer-policy", "no-referrer");
      return result;
    }
    const passkeyOperation = url.pathname.match(
      /^\/api\/v1\/bot\/passkeys\/((?:registration\/(?:start|authorize|finish)|removal\/(?:start|finish)))$/,
    )?.[1];
    if (passkeyOperation) {
      if (origin !== env.BOT_CONSENT_FRONTEND_ORIGIN)
        return json(
          {
            error: {
              code: "invalid_origin",
              message: "接続元を確認できません。",
            },
          },
          403,
        );
      return env
        .BOT_OAUTH_STATE!.get(
          env.BOT_OAUTH_STATE!.idFromName(
            `passkeys:${session.subject.toLowerCase()}`,
          ),
        )
        .fetch(
          new Request("https://internal/passkeys", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              operation: passkeyOperation,
              session: { ...session, claims: {} },
              body,
            }),
          }),
        );
    }
    const match = url.pathname.match(
      /^\/api\/v1\/bot\/(consents|connections)\/([0-9a-f-]{36})\/(prepare|passkey|decision|revoke)$/,
    );
    if (
      !match ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
        match[2],
      )
    )
      return json(
        {
          error: { code: "invalid_request", message: "リクエストが無効です。" },
        },
        400,
      );
    const [, kind, id, operation] = match;
    if (
      (kind === "connections") !== (operation === "revoke") ||
      (!["decision", "passkey"].includes(operation) &&
        (!body ||
          typeof body !== "object" ||
          Array.isArray(body) ||
          Object.keys(body).length !== 0))
    )
      return json(
        {
          error: { code: "invalid_request", message: "リクエストが無効です。" },
        },
        400,
      );
    const account = () =>
      withBotManagementDb(env, (c) => browserBotAccount(c, session));
    const userId = await (operation === "decision"
      ? withConsentStage("account_check", account)
      : account());
    const requestId = crypto.randomUUID();
    return env
      .BOT_OAUTH_STATE!.get(env.BOT_OAUTH_STATE!.idFromName(`consent:${id}`))
      .fetch(
        new Request(`https://internal/${operation}`, {
          method: "POST",
          body: JSON.stringify({
            id,
            requestId,
            actor: { subject: session.subject.toLowerCase(), userId },
            subject: session.subject.toLowerCase(),
            body,
            ...(kind === "consents"
              ? { clientHints: readBotOAuthClientHints(request.headers) }
              : {}),
          }),
          headers: { "content-type": "application/json" },
        }),
      );
  } catch (error) {
    if (error instanceof AuthenticationError)
      return json(
        { error: { code: "unauthorized", message: "認証が必要です。" } },
        401,
      );
    if (error instanceof AuthenticationServiceUnavailableError)
      return json(
        {
          error: {
            code: "temporarily_unavailable",
            message: "認証を確認できませんでした。",
          },
        },
        503,
      );
    const decision = new URL(request.url).pathname.endsWith("/decision");
    if (decision) logConsentFailure(error);
    return json(
      {
        error: {
          code: "temporarily_unavailable",
          message: "接続の処理を完了できませんでした。再試行してください。",
          ...(decision ? { details: consentFailureDetails(error) } : {}),
        },
      },
      503,
    );
  }
}
