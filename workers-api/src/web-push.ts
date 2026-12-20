import type { Env } from "./types.ts";

export class WebPushNotConfiguredError extends Error {}
export class WebPushSubscriptionGoneError extends Error {}
export class WebPushEndpointRejectedError extends Error {}
export class WebPushDeliveryError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "WebPushDeliveryError";
    this.status = status;
  }
}

export type WebPushTarget = { endpoint: string; p256dh: string; auth: string };
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const VAPID_DEFAULT_SUBJECT = "mailto:support@renote.app";
const VAPID_JWT_TTL_SECONDS = 12 * 60 * 60;
const PUSH_TTL_SECONDS = "2419200";
const RECORD_SIZE_BYTES = 4096;
const ECDH_PUBLIC_KEY_BYTES = 65;
const PUSH_ENDPOINT_MAX_BYTES = 2048;
const PUSH_DELIVERY_TIMEOUT_MS = 10_000;

// Supported Web Push providers: Chrome/Edge (FCM), Firefox (Mozilla autopush),
// WNS (Windows notification service), and Safari (Apple). Subdomains match on
// a strict boundary, so e.g. `fcm.googleapis.com.evil.test` is out of scope.
const PUSH_ENDPOINT_HOSTS = [
  "fcm.googleapis.com",
  "push.services.mozilla.com",
  "notify.windows.com",
  "push.apple.com",
];

// Canonicalize and validate a push endpoint: https only, no userinfo, default
// port only, and the host must be a supported push provider. Returns the
// serialized URL so callers store the canonical form. Used at both
// registration and delivery time so stale rows can never be fetched.
export function validatePushEndpoint(endpoint: string): string {
  const trimmed = endpoint.trim();
  if (!trimmed || encoder.encode(trimmed).length > PUSH_ENDPOINT_MAX_BYTES) {
    throw new WebPushEndpointRejectedError("endpoint length is out of range");
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new WebPushEndpointRejectedError("endpoint is not a valid URL");
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) {
    throw new WebPushEndpointRejectedError("endpoint must be an https URL on the default port without credentials");
  }
  const host = url.hostname;
  if (!PUSH_ENDPOINT_HOSTS.some((allowed) => host === allowed || host.endsWith(`.${allowed}`))) {
    throw new WebPushEndpointRejectedError("endpoint host is not a supported push provider");
  }
  return url.toString();
}

const encoder = new TextEncoder();

export function webPushConfigured(env: Env): boolean {
  return Boolean(env.WEB_PUSH_VAPID_PUBLIC_KEY?.trim() && env.WEB_PUSH_VAPID_PRIVATE_KEY?.trim());
}

export function base64UrlEncode(data: ArrayBuffer | Uint8Array): string {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function base64UrlDecode(value: string): Uint8Array {
  const normalized = value.trim().replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function hmac(keyData: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  return crypto.subtle
    .importKey("raw", keyData as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, ["sign"])
    .then((key) => crypto.subtle.sign("HMAC", key, data as BufferSource))
    .then((signature) => new Uint8Array(signature));
}

// RFC 8292 VAPID uses an ES256-signed JWT and the public key.
async function vapidJwt(env: Env, endpoint: string, now: Date): Promise<string> {
  const publicKey = base64UrlDecode(env.WEB_PUSH_VAPID_PUBLIC_KEY!);
  const privateScalar = base64UrlDecode(env.WEB_PUSH_VAPID_PRIVATE_KEY!);
  if (publicKey.length !== ECDH_PUBLIC_KEY_BYTES || publicKey[0] !== 0x04 || privateScalar.length !== 32) {
    throw new WebPushNotConfiguredError("WEB_PUSH_VAPID keys are malformed");
  }
  const key = await crypto.subtle.importKey(
    "jwk",
    {
      kty: "EC",
      crv: "P-256",
      x: base64UrlEncode(publicKey.slice(1, 33)),
      y: base64UrlEncode(publicKey.slice(33, 65)),
      d: base64UrlEncode(privateScalar),
    },
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const header = base64UrlEncode(encoder.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = base64UrlEncode(encoder.encode(JSON.stringify({
    aud: new URL(endpoint).origin,
    exp: Math.floor(now.getTime() / 1000) + VAPID_JWT_TTL_SECONDS,
    sub: env.WEB_PUSH_VAPID_SUBJECT?.trim() || VAPID_DEFAULT_SUBJECT,
  })));
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    encoder.encode(`${header}.${claims}`) as BufferSource,
  );
  return `${header}.${claims}.${base64UrlEncode(signature)}`;
}

// RFC 8291 message encryption with RFC 8188 aes128gcm content coding.
async function encryptPayload(target: WebPushTarget, plaintext: Uint8Array): Promise<Uint8Array> {
  const userAgentPublic = base64UrlDecode(target.p256dh);
  const authSecret = base64UrlDecode(target.auth);
  if (userAgentPublic.length !== ECDH_PUBLIC_KEY_BYTES || authSecret.length === 0) {
    throw new WebPushDeliveryError(0, "subscription keys are malformed");
  }

  const userAgentKey = await crypto.subtle.importKey(
    "raw",
    userAgentPublic as BufferSource,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const appServerPair = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"],
  );
  const appServerPublic = new Uint8Array(await crypto.subtle.exportKey("raw", appServerPair.publicKey));
  const sharedSecret = new Uint8Array(
    await crypto.subtle.deriveBits({ name: "ECDH", public: userAgentKey }, appServerPair.privateKey, 256),
  );

  const prkKey = await hmac(authSecret, sharedSecret);
  const keyInfo = concatBytes(encoder.encode("WebPush: info"), new Uint8Array([0]), userAgentPublic, appServerPublic);
  const ikm = await hmac(prkKey, concatBytes(keyInfo, new Uint8Array([1])));

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, concatBytes(encoder.encode("Content-Encoding: aes128gcm"), new Uint8Array([0, 1])))).slice(0, 16);
  const nonce = (await hmac(prk, concatBytes(encoder.encode("Content-Encoding: nonce"), new Uint8Array([0, 1])))).slice(0, 12);

  const aesKey = await crypto.subtle.importKey("raw", cek as BufferSource, "AES-GCM", false, ["encrypt"]);
  const record = concatBytes(plaintext, new Uint8Array([2]));
  if (record.length > RECORD_SIZE_BYTES - 16) {
    throw new WebPushDeliveryError(0, "payload exceeds a single aes128gcm record");
  }
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce as BufferSource }, aesKey, record as BufferSource));

  const header = new Uint8Array(16 + 4 + 1 + appServerPublic.length);
  const view = new DataView(header.buffer);
  header.set(salt, 0);
  view.setUint32(16, RECORD_SIZE_BYTES);
  header[20] = appServerPublic.length;
  header.set(appServerPublic, 21);
  return concatBytes(header, ciphertext);
}

export async function deliverWebPush(
  env: Env,
  target: WebPushTarget,
  payload: unknown,
  fetchImpl: FetchLike = (input, init) => fetch(input, init),
  now: Date = new Date(),
): Promise<void> {
  if (!webPushConfigured(env)) throw new WebPushNotConfiguredError("WEB_PUSH_VAPID keys are not set");
  const endpoint = validatePushEndpoint(target.endpoint);
  const jwt = await vapidJwt(env, endpoint, now);
  const body = await encryptPayload(target, encoder.encode(JSON.stringify(payload)));
  let response: Response;
  try {
    response = await fetchImpl(endpoint, {
      method: "POST",
      headers: {
        authorization: `vapid t=${jwt}, k=${env.WEB_PUSH_VAPID_PUBLIC_KEY!.trim()}`,
        "content-encoding": "aes128gcm",
        ttl: PUSH_TTL_SECONDS,
      },
      body: body as unknown as BodyInit,
      redirect: "error",
      signal: AbortSignal.timeout(PUSH_DELIVERY_TIMEOUT_MS),
    });
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    if (name === "AbortError" || name === "TimeoutError") {
      throw new WebPushDeliveryError(0, "push service request timed out");
    }
    throw new WebPushDeliveryError(0, "push service request failed");
  }
  if (response.status === 404 || response.status === 410) {
    throw new WebPushSubscriptionGoneError(target.endpoint);
  }
  if (!response.ok) {
    throw new WebPushDeliveryError(response.status, `push service responded ${response.status}`);
  }
}
