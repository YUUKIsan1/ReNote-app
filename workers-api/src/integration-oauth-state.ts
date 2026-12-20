const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const TTL_MS = 10 * 60 * 1_000;

export type OAuthStateOptions = {
  now?: number;
  nonce?: Uint8Array;
};

type StatePayload = {
  v: 1;
  sub: string;
  iat: number;
  exp: number;
  nonce: string;
};

function buffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function base64Url(bytes: Uint8Array, invalid: string): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  const value = btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
  if (value.length === 0) throw new Error(invalid);
  return value;
}

function unbase64Url(value: string, invalid: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error(invalid);
  const padding = "=".repeat((4 - value.length % 4) % 4);
  const binary = atob(value.replaceAll("-", "+").replaceAll("_", "/") + padding);
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  if (base64Url(bytes, invalid) !== value) throw new Error(invalid);
  return bytes;
}

async function hmacKey(secret: string, usage: "sign" | "verify", invalid: string): Promise<CryptoKey> {
  if (secret.length === 0) throw new Error(invalid);
  return crypto.subtle.importKey(
    "raw",
    buffer(encoder.encode(secret)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    [usage],
  );
}

function signedData(context: string, encodedPayload: string): Uint8Array {
  return encoder.encode(`${context}.${encodedPayload}`);
}

function currentTime(now: number | undefined, invalid: string): number {
  const value = now ?? Date.now();
  if (!Number.isSafeInteger(value) || value < 0 || value > Number.MAX_SAFE_INTEGER - TTL_MS) {
    throw new Error(invalid);
  }
  return value;
}

export async function createIntegrationOAuthState(
  subject: string,
  secret: string,
  context: string,
  invalid: string,
  options: OAuthStateOptions = {},
): Promise<string> {
  if (subject.length === 0 || context.length === 0) throw new Error(invalid);
  const now = currentTime(options.now, invalid);
  const nonce = options.nonce ?? crypto.getRandomValues(new Uint8Array(16));
  if (nonce.length !== 16) throw new Error(invalid);
  const payload: StatePayload = {
    v: 1,
    sub: subject,
    iat: now,
    exp: now + TTL_MS,
    nonce: base64Url(nonce, invalid),
  };
  const encodedPayload = base64Url(encoder.encode(JSON.stringify(payload)), invalid);
  const signature = new Uint8Array(await crypto.subtle.sign(
    "HMAC",
    await hmacKey(secret, "sign", invalid),
    buffer(signedData(context, encodedPayload)),
  ));
  return `${encodedPayload}.${base64Url(signature, invalid)}`;
}

export async function verifyIntegrationOAuthState(
  state: string,
  subject: string,
  secret: string,
  context: string,
  invalid: string,
  options: Pick<OAuthStateOptions, "now"> = {},
): Promise<true> {
  try {
    const parts = state.split(".");
    if (parts.length !== 2 || context.length === 0) throw new Error(invalid);
    const [encodedPayload, encodedSignature] = parts as [string, string];
    const signature = unbase64Url(encodedSignature, invalid);
    if (signature.length !== 32 || !await crypto.subtle.verify(
      "HMAC",
      await hmacKey(secret, "verify", invalid),
      buffer(signature),
      buffer(signedData(context, encodedPayload)),
    )) throw new Error(invalid);

    const parsed: unknown = JSON.parse(decoder.decode(unbase64Url(encodedPayload, invalid)));
    if (!parsed || typeof parsed !== "object") throw new Error(invalid);
    const payload = parsed as Partial<StatePayload>;
    const now = currentTime(options.now, invalid);
    if (
      payload.v !== 1 || payload.sub !== subject ||
      !Number.isSafeInteger(payload.iat) || !Number.isSafeInteger(payload.exp) ||
      payload.exp !== payload.iat! + TTL_MS || now < payload.iat! || now > payload.exp! ||
      typeof payload.nonce !== "string" || unbase64Url(payload.nonce, invalid).length !== 16
    ) throw new Error(invalid);
    return true;
  } catch {
    throw new Error(invalid);
  }
}
