const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const SALT = "integrations-access-token-v1";
const INVALID = "Invalid integration token";
const IV_LENGTH = 12;
const TAG_LENGTH = 16;

function buffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function unbase64(value: string): Uint8Array {
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

async function derivedKey(secret: string): Promise<Uint8Array> {
  const material = await crypto.subtle.importKey("raw", encoder.encode(secret), "PBKDF2", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: encoder.encode(SALT), iterations: 65_536 },
    material,
    256,
  ));
}

function serializeToken(value: string): Uint8Array {
  return encoder.encode(JSON.stringify(value));
}

function deserializeToken(bytes: Uint8Array): string {
  const parsed: unknown = JSON.parse(decoder.decode(bytes));
  if (typeof parsed !== "string") throw new Error(INVALID);
  return parsed;
}

export async function encryptIntegrationToken(value: string, secret: string, fixedIv?: Uint8Array): Promise<string> {
  const key = await derivedKey(secret);
  const iv = fixedIv ?? crypto.getRandomValues(new Uint8Array(IV_LENGTH));
  if (iv.length !== IV_LENGTH) throw new Error(INVALID);
  const cipherKey = await crypto.subtle.importKey("raw", buffer(key), "AES-GCM", false, ["encrypt"]);
  const sealed = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: buffer(iv), additionalData: new ArrayBuffer(0), tagLength: 128 },
    cipherKey,
    buffer(serializeToken(value)),
  ));
  const encrypted = sealed.subarray(0, sealed.length - TAG_LENGTH);
  const tag = sealed.subarray(sealed.length - TAG_LENGTH);
  return `${base64(encrypted)}--${base64(iv)}--${base64(tag)}`;
}

export async function decryptIntegrationToken(value: string, secret: string): Promise<string> {
  try {
    const parts = value.split("--");
    if (parts.length !== 3) throw new Error(INVALID);
    const encrypted = unbase64(parts[0]!);
    const iv = unbase64(parts[1]!);
    const tag = unbase64(parts[2]!);
    if (iv.length !== IV_LENGTH || tag.length !== TAG_LENGTH) throw new Error(INVALID);
    const key = await derivedKey(secret);
    const sealed = new Uint8Array(encrypted.length + tag.length);
    sealed.set(encrypted);
    sealed.set(tag, encrypted.length);
    const cipherKey = await crypto.subtle.importKey("raw", buffer(key), "AES-GCM", false, ["decrypt"]);
    const plaintext = new Uint8Array(await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: buffer(iv), additionalData: new ArrayBuffer(0), tagLength: 128 },
      cipherKey,
      buffer(sealed),
    ));
    return deserializeToken(plaintext);
  } catch {
    throw new Error(INVALID);
  }
}
