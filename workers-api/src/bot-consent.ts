import type { PasskeyProof } from "./bot-passkey-db.ts";
import { BOT_SCOPES, validBotScopes } from "./bot-auth.ts";
import type { BotScope } from "./types.ts";

export interface ConsentActor {
  subject: string;
  userId: string;
}
export interface ConsentRequest {
  clientId: string;
  redirectUri: string;
  scope: string[];
  state: string;
  responseType: string;
  codeChallenge?: string;
  codeChallengeMethod?: string;
  resource?: string;
  issuer?: string;
}
export interface ConsentDetails {
  clientId: string;
  clientName: string;
  clientDisplayName?: string | null;
  clientDomain?: string;
  redirectUri: string;
  redirectHost: string;
  redirectIsLoopback: boolean;
  scope: string[];
}
export interface ConsentStorage {
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<unknown>;
}
export interface ConsentDependencies {
  now(): number;
  availableScopes(): readonly BotScope[];
  beginPasskey(
    id: string,
    request: ConsentRequest,
    actor: ConsentActor,
    scopes: BotScope[],
  ): Promise<unknown>;
  verifyPasskey(
    id: string,
    request: ConsentRequest,
    actor: ConsentActor,
    scopes: BotScope[],
    response: unknown,
  ): Promise<PasskeyProof>;
  complete(
    id: string,
    request: ConsentRequest,
    actor: ConsentActor,
    scopes: BotScope[],
    authorizedAt: number,
    lifetimeDays: BotConnectionLifetimeDays,
  ): Promise<{ redirectTo: string; providerGrantId: string }>;
  create(
    id: string,
    request: ConsentRequest,
    actor: ConsentActor,
    scopes: BotScope[],
    grantId: string,
    authorizedAt: number,
    proof: PasskeyProof,
    display: { clientName: string | null; redirectHost: string },
    lifetimeDays: BotConnectionLifetimeDays,
  ): Promise<void>;
  revoke(id: string, grantId: string): Promise<void>;
  deny(request: ConsentRequest): Promise<string>;
}
interface Pending {
  id: string;
  request: ConsentRequest;
  details: ConsentDetails;
  expiresAt: number;
  actor?: ConsentActor;
  nonce?: string;
  spent?: boolean;
}
export class ConsentError extends Error {
  constructor() {
    super("接続リクエストが無効か期限切れです。接続元からやり直してください。");
  }
}
export const BOT_CONNECTION_LIFETIME_DAYS = [1, 7, 30, 90] as const;
export type BotConnectionLifetimeDays = (typeof BOT_CONNECTION_LIFETIME_DAYS)[number];
const DAY_MS = 86400000;
export function connectionLifetimeDays(value: unknown): BotConnectionLifetimeDays | null {
  return BOT_CONNECTION_LIFETIME_DAYS.find(days => days === value) ?? null;
}
export function connectionExpiryAt(authorizedAt: number, days: BotConnectionLifetimeDays): number {
  return authorizedAt + days * DAY_MS;
}
/** Called only inside a Durable Object's blockConcurrencyWhile, including across awaits. */
export class BotConsent {
  readonly storage: ConsentStorage;
  private dependencies: ConsentDependencies;
  constructor(storage: ConsentStorage, dependencies: ConsentDependencies) {
    this.storage = storage;
    this.dependencies = dependencies;
  }
  async start(
    id: string,
    request: ConsentRequest,
    details: ConsentDetails,
  ): Promise<void> {
    if (await this.storage.get("pending")) throw new ConsentError();
    await this.storage.put("pending", {
      id,
      request,
      details,
      expiresAt: this.dependencies.now() + 300000,
    } satisfies Pending);
  }
  private async pending(): Promise<Pending> {
    const state = await this.storage.get<Pending>("pending");
    if (!state || state.spent || state.expiresAt <= this.dependencies.now())
      throw new ConsentError();
    return state;
  }
  private sameActor(a: ConsentActor, b: ConsentActor): boolean {
    return a.subject === b.subject && a.userId === b.userId;
  }
  async prepare(actor: ConsentActor) {
    const state = await this.pending();
    if (state.actor && !this.sameActor(state.actor, actor))
      throw new ConsentError();
    state.actor = actor;
    state.nonce ??= crypto.randomUUID() + crypto.randomUUID();
    await this.storage.put("pending", state);
    const available = this.dependencies.availableScopes();
    return {
      ...state.details,
      availableScopes: state.details.scope.filter(
        (s) => state.request.scope.includes(s) && available.includes(s as BotScope),
      ),
      nonce: state.nonce,
      expiresAt: state.expiresAt,
    };
  }
  async preparePasskey(actor: ConsentActor, raw: unknown) {
    const state = await this.pending();
    const input = raw as { nonce?: unknown; scopes?: unknown } | null;
    if (
      !input ||
      typeof input !== "object" ||
      Array.isArray(input) ||
      Object.keys(input).sort().join(",") !== "nonce,scopes" ||
      !state.actor ||
      !this.sameActor(state.actor, actor) ||
      input.nonce !== state.nonce ||
      !this.allowedSelection(state, input.scopes)
    )
      throw new ConsentError();
    return {
      options: await this.dependencies.beginPasskey(
        state.id,
        state.request,
        actor,
        input.scopes as BotScope[],
      ),
    };
  }
  private allowedSelection(state: Pending, scopes: unknown): scopes is BotScope[] {
    const available = this.dependencies.availableScopes();
    return (
      validBotScopes(scopes) &&
      scopes.every(
        (s) =>
          state.request.scope.includes(s) &&
          available.includes(s),
      )
    );
  }
  async decide(
    actor: ConsentActor,
    raw: unknown,
  ): Promise<{ redirectTo: string }> {
    const state = await this.pending();
    const input = raw as {
      nonce?: unknown;
      decision?: unknown;
      scopes?: unknown;
      response?: unknown;
      lifetime_days?: unknown;
    } | null;
    const approve = input?.decision === "approve";
    const lifetimeDays = approve ? connectionLifetimeDays(input?.lifetime_days) : null;
    if (
      !input ||
      typeof input !== "object" ||
      Array.isArray(input) ||
      Object.keys(input).sort().join(",") !==
        (approve
          ? "decision,lifetime_days,nonce,response,scopes"
          : "decision,nonce,scopes") ||
      (approve && !lifetimeDays) ||
      !state.actor ||
      !this.sameActor(state.actor, actor) ||
      input.nonce !== state.nonce ||
      !["approve", "deny"].includes(String(input.decision)) ||
      !Array.isArray(input.scopes) ||
      input.scopes.length > BOT_SCOPES.length
    )
      throw new ConsentError();
    if (input.decision === "deny" && input.scopes.length !== 0)
      throw new ConsentError();
    if (
      input.decision === "approve" &&
      !this.allowedSelection(state, input.scopes)
    )
      throw new ConsentError();
    // Write before provider/SQL side effects. A lost response requires fresh authorization.
    await this.storage.put("pending", {
      id: state.id,
      spent: true,
      expiresAt: state.expiresAt,
    });
    if (input.decision === "deny")
      return { redirectTo: await this.dependencies.deny(state.request) };
    const scopes = input.scopes as BotScope[];
    const proof = await this.dependencies.verifyPasskey(
      state.id,
      state.request,
      actor,
      scopes,
      input.response,
    );
    const authorizedAt = this.dependencies.now();
    if (!this.allowedSelection(state, scopes)) throw new ConsentError();
    if (!lifetimeDays) throw new ConsentError();
    const result = await this.dependencies.complete(
      state.id,
      state.request,
      actor,
      scopes,
      authorizedAt,
      lifetimeDays,
    );
    // Persist cleanup intent before attempting SQL. An object restart cannot orphan an enabled code.
    await this.storage.put("uncommitted", {
      id: state.id,
      grantId: result.providerGrantId,
      subject: actor.subject,
      until: connectionExpiryAt(authorizedAt, lifetimeDays) + DAY_MS,
    });
    try {
      if (!this.allowedSelection(state, scopes)) throw new ConsentError();
      await this.dependencies.create(
        state.id,
        state.request,
        actor,
        scopes,
        result.providerGrantId,
        authorizedAt,
        proof,
        {
          clientName: state.details.clientDisplayName ?? null,
          redirectHost: new URL(state.request.redirectUri).hostname,
        },
        lifetimeDays,
      );
      await this.storage.delete("uncommitted");
      return { redirectTo: result.redirectTo };
    } catch (error) {
      await this.dependencies.revoke(state.id, result.providerGrantId);
      await this.storage.delete("uncommitted");
      throw error;
    }
  }
}
