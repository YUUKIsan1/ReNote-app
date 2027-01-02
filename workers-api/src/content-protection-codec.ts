const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
export const CONTENT_KEY_VERSION = 1;
export type ContentKind = "document" | "memo";
export type ContentTarget = { kind: ContentKind; userId: string; id: string };

export class ContentKeyError extends Error {
  constructor() { super("保護された本文を処理できません。設定を確認してください。"); }
}

async function key(secret: string | undefined) {
  if (!secret?.trim()) throw new ContentKeyError();
  const material = await crypto.subtle.importKey("raw", encoder.encode(secret), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: encoder.encode("renote-content-protection-v1"), iterations: 65_536, hash: "SHA-256" },
    material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"],
  );
}

function aad({ kind, userId, id }: ContentTarget) {
  return encoder.encode(JSON.stringify(["renote.body", CONTENT_KEY_VERSION, userId, kind, id]));
}

export async function encryptContent(secret: string | undefined, target: ContentTarget, text: string) {
  try {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: aad(target), tagLength: 128 }, await key(secret), encoder.encode(text),
    );
    let binary = String.fromCharCode(...iv);
    const bytes = new Uint8Array(data);
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return `v${CONTENT_KEY_VERSION}.${btoa(binary)}`;
  } catch { throw new ContentKeyError(); }
}

export async function decryptContent(secret: string | undefined, target: ContentTarget, value: string, version: number) {
  try {
    if (version !== CONTENT_KEY_VERSION || !value.startsWith(`v${version}.`)) throw new ContentKeyError();
    const bytes = Uint8Array.from(atob(value.slice(value.indexOf(".") + 1)), c => c.charCodeAt(0));
    if (bytes.length < 28) throw new ContentKeyError();
    const data = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: bytes.subarray(0, 12), additionalData: aad(target), tagLength: 128 },
      await key(secret), bytes.subarray(12),
    );
    return decoder.decode(data);
  } catch { throw new ContentKeyError(); }
}
