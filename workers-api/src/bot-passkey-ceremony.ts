import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { BotPasskeyError } from "./bot-passkey-auth.ts";
import type {
  PasskeyProof,
  PasskeyRecord,
  PasskeySnapshot,
} from "./bot-passkey-db.ts";
import type { ConsentStorage } from "./bot-consent.ts";
import type { Env } from "./types.ts";
export interface PasskeyConfig {
  rpID: string;
  origin: string;
}
export function passkeyConfig(env: Env): PasskeyConfig {
  const raw = env.BOT_CONSENT_FRONTEND_ORIGIN;
  const url = new URL(raw ?? "");
  if (
    url.protocol !== "https:" ||
    url.origin !== raw ||
    !url.hostname.includes(".") ||
    !(env.FRONTEND_URLS ?? "")
      .split(",")
      .map((s) => s.trim())
      .includes(raw!)
  )
    throw new BotPasskeyError();
  return { rpID: url.hostname, origin: url.origin };
}
export interface ProofBinding {
  subject: string;
  purpose: string;
  request: string;
  client?: string;
  scopes?: string[];
  target?: string;
}
const fingerprint = (b: ProofBinding) =>
  JSON.stringify([
    b.subject,
    b.purpose,
    b.request,
    b.client ?? null,
    [...(b.scopes ?? [])].sort(),
    b.target ?? null,
  ]);
interface PendingProof {
  binding: string;
  challenge: string;
  expiresAt: number;
  ids: string[];
  origin: string;
  rpID: string;
}
/** Only under the owning Durable Object's blockConcurrencyWhile. Failed verifications also consume. */
export async function beginAssertion(
  storage: ConsentStorage,
  binding: ProofBinding,
  snapshot: PasskeySnapshot,
  config: PasskeyConfig,
  now: number,
) {
  if (!snapshot.bootstrapped || !snapshot.keys.length)
    throw new BotPasskeyError();
  const options = await generateAuthenticationOptions({
    rpID: config.rpID,
    timeout: 120000,
    userVerification: "required",
    allowCredentials: snapshot.keys.map((k) => ({ id: k.credentialId })),
  });
  await storage.put("passkey_assertion", {
    binding: fingerprint(binding),
    challenge: options.challenge,
    expiresAt: now + 120000,
    ids: snapshot.keys.map((k) => k.id),
    ...config,
  } satisfies PendingProof);
  return options;
}
function responseBody(
  raw: unknown,
): AuthenticationResponseJSON | RegistrationResponseJSON {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new BotPasskeyError();
  const body = raw as AuthenticationResponseJSON | RegistrationResponseJSON;
  if (
    typeof body.id !== "string" ||
    body.id.length > 1400 ||
    body.rawId !== body.id ||
    body.type !== "public-key" ||
    !body.response ||
    typeof body.response.clientDataJSON !== "string" ||
    body.response.clientDataJSON.length > 4096
  )
    throw new BotPasskeyError();
  try {
    const data = JSON.parse(
      new TextDecoder().decode(
        Uint8Array.from(
          atob(
            body.response.clientDataJSON.replace(/-/g, "+").replace(/_/g, "/"),
          ),
          (c) => c.charCodeAt(0),
        ),
      ),
    );
    if (
      (data.crossOrigin !== undefined && data.crossOrigin !== false) ||
      data.topOrigin !== undefined
    )
      throw new BotPasskeyError();
  } catch {
    throw new BotPasskeyError();
  }
  return body;
}
export async function verifyAssertion(
  storage: ConsentStorage,
  binding: ProofBinding,
  raw: unknown,
  current: () => Promise<PasskeySnapshot>,
  config: PasskeyConfig,
  now: number,
): Promise<PasskeyProof> {
  const pending = await storage.get<PendingProof>("passkey_assertion");
  await storage.delete("passkey_assertion");
  if (
    !pending ||
    pending.binding !== fingerprint(binding) ||
    now >= pending.expiresAt ||
    pending.origin !== config.origin ||
    pending.rpID !== config.rpID
  )
    throw new BotPasskeyError();
  const response = responseBody(raw) as AuthenticationResponseJSON;
  const snapshot = await current();
  const key =
    snapshot.bootstrapped &&
    snapshot.keys.find(
      (k) => pending.ids.includes(k.id) && k.credentialId === response.id,
    );
  if (!key) throw new BotPasskeyError();
  try {
    const result = await verifyAuthenticationResponse({
      response,
      expectedChallenge: pending.challenge,
      expectedOrigin: config.origin,
      expectedRPID: config.rpID,
      credential: {
        id: key.credentialId,
        publicKey: new Uint8Array(key.publicKey),
        counter: key.counter,
      },
      requireUserVerification: true,
    });
    if (!result.verified || !result.authenticationInfo.userVerified)
      throw new BotPasskeyError();
    return {
      ...key,
      rpID: config.rpID,
      previousCounter: key.counter,
      newCounter: result.authenticationInfo.newCounter,
    };
  } catch {
    throw new BotPasskeyError();
  }
}
export async function registrationOptions(
  subject: string,
  keys: PasskeyRecord[],
  config: PasskeyConfig,
) {
  return generateRegistrationOptions({
    rpName: "ReNote Bot",
    rpID: config.rpID,
    userName: "ReNote Bot",
    userID: new TextEncoder().encode(subject),
    attestationType: "none",
    timeout: 120000,
    supportedAlgorithmIDs: [-7, -257],
    authenticatorSelection: {
      residentKey: "required",
      userVerification: "required",
    },
    excludeCredentials: keys.map((k) => ({ id: k.credentialId })),
  });
}
export async function verifyRegistration(
  raw: unknown,
  challenge: string,
  config: PasskeyConfig,
): Promise<PasskeyRecord> {
  const response = responseBody(raw) as RegistrationResponseJSON;
  try {
    const result = await verifyRegistrationResponse({
      response,
      expectedChallenge: challenge,
      expectedOrigin: config.origin,
      expectedRPID: config.rpID,
      requireUserVerification: true,
      supportedAlgorithmIDs: [-7, -257],
    });
    if (!result.verified || !result.registrationInfo?.userVerified)
      throw new BotPasskeyError();
    const c = result.registrationInfo.credential;
    return {
      id: crypto.randomUUID(),
      credentialId: c.id,
      publicKey: c.publicKey,
      counter: c.counter,
    };
  } catch {
    throw new BotPasskeyError();
  }
}
