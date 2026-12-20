import {
  BotPasskeyError,
  hasRecentPrimaryAuth,
  requireFreshBootstrapProof,
} from "./bot-passkey-auth.ts";
import {
  beginAssertion,
  verifyAssertion,
  registrationOptions,
  verifyRegistration,
  type PasskeyConfig,
} from "./bot-passkey-ceremony.ts";
import type {
  PasskeyProof,
  PasskeyRecord,
  PasskeySnapshot,
} from "./bot-passkey-db.ts";
import type { ConsentStorage } from "./bot-consent.ts";
import type { AuthenticatedSession } from "./types.ts";
interface Dependencies {
  now(): number;
  config: PasskeyConfig;
  /** 併用: also accept the legacy fresh-password re-auth for the first passkey. Default false (TOTP only). */
  allowPasswordBootstrap?: boolean;
  snapshot(subject: string): Promise<PasskeySnapshot>;
  insert(
    subject: string,
    key: PasskeyRecord,
    proof: PasskeyProof | null,
  ): Promise<void>;
  remove(subject: string, id: string, proof: PasskeyProof): Promise<void>;
}
interface Flow {
  id: string;
  subject: string;
  sessionId: string;
  startedAt: number;
  expiresAt: number;
  purpose: "register" | "remove";
  stage: "authorize" | "register" | "remove" | "spent";
  initial: boolean;
  target?: string;
  challenge?: string;
  proof?: PasskeyProof | null;
  authorizedSessionId?: string;
}
const object = (raw: unknown, keys: string[]): Record<string, unknown> => {
  if (
    !raw ||
    typeof raw !== "object" ||
    Array.isArray(raw) ||
    Object.keys(raw).sort().join(",") !== keys.sort().join(",")
  )
    throw new BotPasskeyError();
  return raw as Record<string, unknown>;
};
/** Subject-specific private Durable Object; all methods run inside blockConcurrencyWhile. */
export class BotPasskeyManagement {
  private storage: ConsentStorage;
  private deps: Dependencies;
  constructor(storage: ConsentStorage, deps: Dependencies) {
    this.storage = storage;
    this.deps = deps;
  }
  private binding(flow: Flow) {
    return {
      subject: flow.subject,
      purpose: flow.purpose,
      request: flow.id,
      target: flow.target,
    };
  }
  async handle(
    operation: string,
    session: AuthenticatedSession,
    raw: unknown,
  ): Promise<Record<string, unknown>> {
    const subject = session.subject.toLowerCase(),
      now = this.deps.now(),
      config = this.deps.config;
    const snapshot = () => this.deps.snapshot(subject);
    if (operation === "list") {
      const current = await snapshot();
      return {
        bootstrapped: current.bootstrapped,
        keys: current.keys.map((k) => ({ id: k.id, created_at: k.createdAt })),
        can_add:
          current.keys.length < 5 &&
          current.total < 20 &&
          (!current.bootstrapped || current.keys.length > 0),
        recovery_available: false,
      };
    }
    if (operation === "registration/start" || operation === "removal/start") {
      const input = object(
        raw,
        operation === "registration/start" ? [] : ["keyId"],
      );
      const current = await snapshot();
      if (!session.authentication?.sessionId) throw new BotPasskeyError();
      const register = operation === "registration/start";
      if (
        register &&
        (current.keys.length >= 5 ||
          current.total >= 20 ||
          (current.bootstrapped && !current.keys.length))
      )
        throw new BotPasskeyError();
      if (
        !register &&
        (typeof input.keyId !== "string" ||
          !current.keys.some((k) => k.id === input.keyId))
      )
        throw new BotPasskeyError();
      const initial = register && !current.bootstrapped;
      const recentLogin = hasRecentPrimaryAuth(session, now);
      // Without 併用 the only bootstrap path needs a recent sign-in; tell the UI before any
      // TOTP enrollment so the user re-signs in first (authorize re-checks it).
      if (initial && !recentLogin && this.deps.allowPasswordBootstrap !== true)
        throw new BotPasskeyError("recent_login_required");
      const flow: Flow = {
        id: crypto.randomUUID(),
        subject,
        sessionId: session.authentication.sessionId,
        startedAt: now,
        expiresAt: now + 300000,
        purpose: register ? "register" : "remove",
        stage: register ? "authorize" : "remove",
        initial: !current.bootstrapped,
        ...(!register ? { target: input.keyId as string } : {}),
      };
      // Starting another flow invalidates all old management confirmations for this subject.
      await this.storage.delete("passkey_assertion");
      const options = flow.initial
        ? undefined
        : await beginAssertion(
            this.storage,
            this.binding(flow),
            current,
            config,
            now,
          );
      await this.storage.put("passkey_flow", flow);
      return {
        flowId: flow.id,
        authorization: flow.initial ? "totp" : "passkey",
        ...(flow.initial
          ? {
              password_fallback: this.deps.allowPasswordBootstrap === true,
              recent_login_required: !recentLogin,
            }
          : {}),
        ...(options ? { options } : {}),
        expiresAt: flow.expiresAt,
      };
    }
    const input = object(
      raw,
      operation === "registration/authorize" &&
        !(raw as Record<string, unknown>)?.response
        ? ["flowId"]
        : ["flowId", "response"],
    );
    const flow = await this.storage.get<Flow>("passkey_flow");
    if (
      flow &&
      flow.id === input.flowId &&
      flow.subject === subject &&
      flow.stage !== "spent" &&
      now >= flow.expiresAt
    ) {
      await this.storage.put("passkey_flow", { ...flow, stage: "spent" });
      throw new BotPasskeyError("passkey_flow_expired");
    }
    if (
      !flow ||
      flow.id !== input.flowId ||
      flow.subject !== subject ||
      now >= flow.expiresAt ||
      flow.stage === "spent"
    )
      throw new BotPasskeyError();
    await this.storage.put("passkey_flow", { ...flow, stage: "spent" });
    if (
      operation === "registration/authorize" &&
      flow.purpose === "register" &&
      flow.stage === "authorize"
    ) {
      let proof: PasskeyProof | null = null;
      if (flow.initial) {
        object(raw, ["flowId"]);
        requireFreshBootstrapProof(session, flow, now, {
          allowPassword: this.deps.allowPasswordBootstrap === true,
        });
      } else {
        object(raw, ["flowId", "response"]);
        proof = await verifyAssertion(
          this.storage,
          this.binding(flow),
          input.response,
          snapshot,
          config,
          now,
        );
      }
      const current = await snapshot();
      if (
        current.bootstrapped === flow.initial ||
        current.keys.length >= 5 ||
        current.total >= 20
      )
        throw new BotPasskeyError();
      const options = await registrationOptions(subject, current.keys, config);
      await this.storage.put("passkey_flow", {
        ...flow,
        stage: "register",
        expiresAt: Math.min(flow.expiresAt, now + 120000),
        challenge: options.challenge,
        proof,
        authorizedSessionId: session.authentication?.sessionId,
      });
      return {
        flowId: flow.id,
        options,
        expiresAt: Math.min(flow.expiresAt, now + 120000),
      };
    }
    if (
      operation === "registration/finish" &&
      flow.purpose === "register" &&
      flow.stage === "register" &&
      flow.challenge &&
      flow.authorizedSessionId &&
      flow.authorizedSessionId === session.authentication?.sessionId
    ) {
      const key = await verifyRegistration(
        input.response,
        flow.challenge,
        config,
      );
      await this.deps.insert(subject, key, flow.proof ?? null);
      return { registered: true };
    }
    if (
      operation === "removal/finish" &&
      flow.purpose === "remove" &&
      flow.stage === "remove" &&
      flow.target
    ) {
      const proof = await verifyAssertion(
        this.storage,
        this.binding(flow),
        input.response,
        snapshot,
        config,
        now,
      );
      await this.deps.remove(subject, flow.target, proof);
      return { removed: true };
    }
    throw new BotPasskeyError();
  }
}
