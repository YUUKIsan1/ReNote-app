import {
  withConsentStage,
  consentFailureDetails,
  logConsentFailure,
} from "./bot-consent-failure.ts";
import { BotPasskeyError } from "./bot-passkey-auth.ts";
import { BotPasskeyManagement } from "./bot-passkey-management.ts";
import {
  beginAssertion,
  verifyAssertion,
  passkeyConfig,
} from "./bot-passkey-ceremony.ts";
import {
  passkeySnapshot,
  insertPasskey,
  revokePasskey,
} from "./bot-passkey-db.ts";
import { AuthenticationError } from "./auth.ts";
import { availableBotScopes } from "./bot-auth.ts";
import { finishBotRevocation, type Revocation } from "./bot-revocation.ts";
import { exchangeBotCredential } from "./bot-refresh-reuse.ts";
import {
  BotConsent,
  ConsentError,
  connectionExpiryAt,
  connectionLifetimeDays,
  type ConsentActor,
  type ConsentStorage,
} from "./bot-consent.ts";
import {
  botAuthorizationServer,
  botOAuthConfig,
  type BotGrantProps,
} from "./bot-oauth-provider.ts";
import { createBotConnection, revokeBotConnection } from "./bot-connections.ts";
import { withBotManagementDb } from "./bot-management-db.ts";
import { logBotOAuthEvent } from "./bot-oauth-observation.ts";
import type { AuthenticatedSession, Env } from "./types.ts";

interface Storage extends ConsentStorage {
  setAlarm(time: number): Promise<void>;
  deleteAll(): Promise<void>;
}
interface State {
  storage: Storage;
  blockConcurrencyWhile<T>(callback: () => Promise<T>): Promise<T>;
}
const browser = (subject: string): AuthenticatedSession => ({
  kind: "browser",
  subject,
  role: "authenticated",
  claims: {},
});
const response = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "cache-control": "no-store", "referrer-policy": "no-referrer" },
  });

/** Private DO only: public requests never choose internal subject, request metadata or grant IDs. */
export class BotOAuthState {
  private state: State;
  private env: Env;
  constructor(state: State, env: Env) {
    this.state = state;
    this.env = env;
  }
  private consent(requestId?: unknown, clientHints?: unknown) {
    const oauth = botAuthorizationServer(this.env).getOAuthApi(this.env);
    const storage = this.state.storage;
    const config = () => passkeyConfig(this.env);
    const snapshot = (subject: string) =>
      withBotManagementDb(this.env, (c) =>
        passkeySnapshot(c, subject, config().rpID),
      );
    const binding = (
      id: string,
      request: { clientId: string },
      actor: ConsentActor,
      scopes: string[],
    ) => ({
      subject: actor.subject,
      purpose: "consent",
      request: id,
      client: request.clientId,
      scopes,
    });
    return new BotConsent(storage, {
      availableScopes: () => availableBotScopes(this.env),
      beginPasskey: async (id, request, actor, scopes) =>
        beginAssertion(
          storage,
          binding(id, request, actor, scopes),
          await snapshot(actor.subject),
          config(),
          Date.now(),
        ),
      verifyPasskey: async (id, request, actor, scopes, assertion) =>
        withConsentStage("passkey_verification", () =>
          verifyAssertion(
            storage,
            binding(id, request, actor, scopes),
            assertion,
            () => snapshot(actor.subject),
            config(),
            Date.now(),
          ),
        ),
      now: () => Date.now(),
      complete: async (id, request, actor, scopes, authorizedAt, lifetimeDays) =>
        withConsentStage("authorization", async () => {
          const lifetime = connectionLifetimeDays(lifetimeDays);
          if (!lifetime) throw new ConsentError();
          const props: BotGrantProps = {
            subject: actor.subject,
            connectionId: id,
            consentVersion: 1,
            authorizedAt,
            absoluteExpiry: connectionExpiryAt(authorizedAt, lifetime),
          };
          const { redirectTo } = await oauth.completeAuthorization({
            request,
            userId: id,
            metadata: {},
            scope: scopes,
            props,
            revokeExistingGrants: false,
          });
          // 1.2.3's documented opaque code format. Never log or persist the code.
          const parts = new URL(redirectTo).searchParams.get("code")?.split(":");
          if (
            !parts ||
            parts.length !== 3 ||
            parts[0] !== id ||
            !/^[\w-]{16,128}$/.test(parts[1])
          )
            throw new Error("Invalid provider code");
          return { redirectTo, providerGrantId: parts[1] };
        }),
      create: async (
        id,
        request,
        actor,
        scopes,
        grantId,
        authorizedAt,
        proof,
        display,
        lifetimeDays,
      ) => {
        const lifetime = connectionLifetimeDays(lifetimeDays);
        if (!proof) throw new BotPasskeyError();
        if (!lifetime) throw new ConsentError();
        await withConsentStage("connection_save", () =>
          withBotManagementDb(this.env, (client) =>
            createBotConnection(client, browser(actor.subject), {
              id,
              expectedUserId: actor.userId,
              clientId: request.clientId,
              providerGrantId: grantId,
              scopes,
              expiresAt: new Date(connectionExpiryAt(authorizedAt, lifetime)),
              consentVersion: 1,
              passkeyProof: proof,
              clientName: display.clientName,
              redirectHost: display.redirectHost,
            }),
          ),
        );
        logBotOAuthEvent("connection_created", 201, requestId, clientHints);
      },
      revoke: async (id, grantId) => {
        await oauth.revokeGrant(grantId, id);
      },
      deny: async (request) => {
        // Redirect only to the exact URI already validated and stored by the provider.
        const url = new URL(request.redirectUri);
        url.searchParams.set("error", "access_denied");
        if (request.state) url.searchParams.set("state", request.state);
        url.searchParams.set("iss", botOAuthConfig(this.env).issuer);
        return url.toString();
      },
    });
  }
  async fetch(request: Request): Promise<Response> {
    return this.state.blockConcurrencyWhile(async () => {
      const path = new URL(request.url).pathname;
      try {
        // A separate, fixed-name instance is used only by the overnight cron.
        // blockConcurrencyWhile serializes the read + write across all isolates.
        if (path === "/internal/overnight-wake" && request.method === "POST") {
          const night: unknown = await request.json();
          if (typeof night !== "number" || !Number.isSafeInteger(night) || night <= 0) return response({}, 400);
          const last = await this.state.storage.get<number>("lastNight");
          if (last !== undefined && last >= night) return response({}, 409);
          await this.state.storage.put("lastNight", night);
          return response({}, 201);
        }
        if (path === "/oauth/bot/token") {
          try {
            return await exchangeBotCredential(this.state.storage, request,
              validated => botAuthorizationServer(this.env, validated).fetch(request, this.env,
                {} as Parameters<ReturnType<typeof botAuthorizationServer>["fetch"]>[2]),
              binding => this.cleanupRevocation(binding), this.env.BOT_REFRESH_REUSE_REVOKE_ENABLED);
          } catch {
            return response({ error: "temporarily_unavailable" }, 503);
          }
        }
        const input = (await request.json()) as {
          id: string;
          requestId?: unknown;
          clientHints?: unknown;
          request: Parameters<BotConsent["start"]>[1];
          details: Parameters<BotConsent["start"]>[2];
          actor: ConsentActor;
          body: unknown;
          subject: string;
          session: AuthenticatedSession;
          operation: string;
        };
        if (path === "/passkeys") {
          const config = passkeyConfig(this.env);
          const manager = new BotPasskeyManagement(this.state.storage, {
            now: () => Date.now(),
            config,
            allowPasswordBootstrap:
              this.env.BOT_PASSKEY_PASSWORD_REAUTH_ENABLED === "true",
            snapshot: (subject) =>
              withBotManagementDb(this.env, (c) =>
                passkeySnapshot(c, subject, config.rpID),
              ),
            insert: (subject, key, proof) =>
              withBotManagementDb(this.env, (c) =>
                insertPasskey(c, subject, config.rpID, key, proof),
              ),
            remove: (subject, id, proof) =>
              withBotManagementDb(this.env, (c) =>
                revokePasskey(c, subject, config.rpID, id, proof),
              ),
          });
          if (input.operation !== "list")
            await this.state.storage.setAlarm(Date.now() + 310000);
          return response(
            await manager.handle(input.operation, input.session, input.body),
          );
        }
        if (path === "/start") {
          await this.state.storage.setAlarm(Date.now() + 310000);
          await this.consent().start(input.id, input.request, input.details);
          logBotOAuthEvent("authorization_started", 200);
          return response({});
        }
        if (
          path === "/prepare" ||
          path === "/decision" ||
          path === "/passkey"
        ) {
          const decision = (input.body as { decision?: unknown } | null)
            ?.decision;
          const action =
            path === "/prepare"
              ? "consent_prepared"
              : path === "/decision" && decision === "approve"
                ? "consent_approved"
                : path === "/decision" && decision === "deny"
                  ? "consent_denied"
                  : undefined;
          try {
            const consent = this.consent(input.requestId, input.clientHints);
            const result =
              path === "/prepare"
                ? await consent.prepare(input.actor)
                : path === "/passkey"
                  ? await consent.preparePasskey(input.actor, input.body)
                  : await consent.decide(input.actor, input.body);
            if (action)
              logBotOAuthEvent(action, 200, input.requestId, input.clientHints);
            return response(result);
          } catch (error) {
            if (
              path === "/decision" &&
              !(error instanceof ConsentError) &&
              !(error instanceof BotPasskeyError)
            ) logConsentFailure(error);
            if (action)
              logBotOAuthEvent(
                action,
                error instanceof ConsentError ||
                  error instanceof BotPasskeyError
                  ? 400
                  : 503,
                input.requestId,
                input.clientHints,
              );
            throw error;
          }
        }
        if (path === "/revoke") {
          const pending = await this.cleanupRevocation({
            id: input.id,
            subject: input.subject,
          });
          return response({ revoked: true, provider_cleanup_pending: pending });
        }
        return response({ error: "not_found" }, 404);
      } catch (error) {
        if (error instanceof ConsentError || error instanceof BotPasskeyError)
          return response(
            {
              error: {
                code:
                  error instanceof BotPasskeyError
                    ? error.code
                    : "invalid_consent",
                message: error.message,
              },
            },
            400,
          );
        return response(
          {
            error: {
              code: "temporarily_unavailable",
              message:
                "接続の処理を完了できませんでした。接続一覧を確認してから再試行してください。",
              ...(path === "/decision" ? { details: consentFailureDetails(error) } : {}),
            },
          },
          503,
        );
      }
    });
  }
  private async cleanupRevocation(input?: {
    id: string;
    subject: string;
    expectedGrantId?: string;
  }): Promise<boolean> {
    const reuse = Boolean(input?.expectedGrantId || (await this.state.storage.get<Revocation>("revocation"))?.expectedGrantId);
    try {
      const pending = await finishBotRevocation(
        this.state.storage,
        {
          revokeSql: async (subject, id, expectedGrantId) => {
            try {
              const grant = await withBotManagementDb(this.env, (c) =>
                revokeBotConnection(c, browser(subject), id, expectedGrantId),
              );
              if (expectedGrantId && grant?.changed) logBotOAuthEvent("refresh_reuse_revoked", 200);
              return grant;
            } catch (error) {
              if (error instanceof AuthenticationError) return null;
              throw error;
            }
          },
          revokeProvider: async (id, grantId) => {
            await botAuthorizationServer(this.env)
              .getOAuthApi(this.env)
              .revokeGrant(grantId, id);
          },
          recordAudit: async id => {
            await withBotManagementDb(this.env, c => c.query(
              "SELECT public.flush_bot_refresh_reuse_audit($1::uuid)", [id]));
          },
        },
        input,
      );
      if (reuse && pending) logBotOAuthEvent("refresh_reuse_pending", 503);
      return pending;
    } catch (error) {
      if (reuse) logBotOAuthEvent("refresh_reuse_pending", 503);
      throw error;
    }
  }
  async alarm(): Promise<void> {
    await this.state.blockConcurrencyWhile(async () => {
      const leftover = await this.state.storage.get<{
        id: string;
        grantId: string;
        subject: string;
        until: number;
      }>("uncommitted");
      const revoke = await this.state.storage.get<Revocation>("revocation");
      try {
        if (leftover && leftover.until > Date.now()) {
          // SQL may have committed before a crash. Revoke it before deleting the provider grant.
          try {
            await withBotManagementDb(this.env, (c) =>
              revokeBotConnection(c, browser(leftover.subject), leftover.id),
            );
          } catch (error) {
            if (!(error instanceof AuthenticationError)) throw error;
          }
          await botAuthorizationServer(this.env)
            .getOAuthApi(this.env)
            .revokeGrant(leftover.grantId, leftover.id);
          await this.state.storage.delete("uncommitted");
        }
        if (
          revoke &&
          (revoke.expectedGrantId || revoke.until > Date.now()) &&
          (await this.cleanupRevocation())
        ) {
          await this.state.storage.setAlarm(Date.now() + 300000);
          return;
        }
        const spentUntil = await this.state.storage.get<number>("spentUntil");
        if (spentUntil && spentUntil > Date.now()) {
          await this.state.storage.setAlarm(spentUntil);
          return;
        }
        await this.state.storage.deleteAll();
      } catch {
        await this.state.storage.setAlarm(Date.now() + 300000);
      }
    });
  }
}
