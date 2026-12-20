import type { DocumentListInput } from "./bot-documents.ts";
type ReadCursorInput = { project_id?: string; status?: string; limit: number; cursor?: string };
import type { VerifiedBotToken } from "./types.ts";
export interface BotRequestCursorInput {
  view: "pending" | "completed";
  direction?: "received" | "sent";
  mode?: "overnight";
  limit: number;
  cursor?: string;
}
export class InvalidBotCursor extends Error {}
const encoder = new TextEncoder();
const base64 = (value: Uint8Array) =>
  btoa(String.fromCharCode(...value))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
const bytes = (value: string) =>
  Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), (c) =>
    c.charCodeAt(0),
  );
export function validCursorSecret(secret: unknown): secret is string {
  return (
    typeof secret === "string" &&
    encoder.encode(secret).length >= 32 &&
    secret.length <= 512
  );
}
async function key(secret: string) {
  if (!validCursorSecret(secret)) throw new InvalidBotCursor();
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}
async function context(token: VerifiedBotToken, input: ReadCursorInput, scope: "tasks:read" | "documents:read") {
  const raw = JSON.stringify([
    token.issuer,
    token.resource,
    token.subject,
    token.connectionId,
    token.clientId,
    token.providerGrantId,
    token.consentVersion,
    [...token.scopes].sort(),
    scope,
    input.project_id ?? null,
    input.status ?? null,
    input.limit,
  ]);
  return base64(
    new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(raw))),
  );
}
export async function encodeBotCursor(
  secret: string,
  token: VerifiedBotToken,
  input: ReadCursorInput,
  lastId: string,
  scope: "tasks:read" | "documents:read" = "tasks:read",
) {
  const payload = base64(
    encoder.encode(
      JSON.stringify({
        v: 1,
        last: lastId,
        expires: Math.floor(Date.now() / 1000) + 900,
        context: await context(token, input, scope),
      }),
    ),
  );
  const signature = base64(
    new Uint8Array(
      await crypto.subtle.sign(
        "HMAC",
        await key(secret),
        encoder.encode(payload),
      ),
    ),
  );
  return payload + "." + signature;
}
export async function decodeBotCursor(
  secret: string,
  token: VerifiedBotToken,
  input: ReadCursorInput,
  scope: "tasks:read" | "documents:read" = "tasks:read",
): Promise<string | null> {
  if (input.cursor === undefined) return null;
  try {
    if (
      !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(input.cursor) ||
      input.cursor.length > 2048
    )
      throw new Error();
    const [payload, signature] = input.cursor.split(".");
    if (
      !(await crypto.subtle.verify(
        "HMAC",
        await key(secret),
        bytes(signature),
        encoder.encode(payload),
      ))
    )
      throw new Error();
    const value = JSON.parse(new TextDecoder().decode(bytes(payload)));
    if (
      value.v !== 1 ||
      !Number.isSafeInteger(value.expires) ||
      value.expires <= Date.now() / 1000 ||
      value.context !== (await context(token, input, scope)) ||
      typeof value.last !== "string" ||
      !/^[1-9][0-9]{0,18}$/.test(value.last) ||
      BigInt(value.last) > 9223372036854775807n
    )
      throw new Error();
    return value.last;
  } catch {
    throw new InvalidBotCursor();
  }
}

const REQUEST_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
async function requestContext(token: VerifiedBotToken, input: BotRequestCursorInput) {
  const raw = JSON.stringify([
    token.issuer,
    token.resource,
    token.subject,
    token.connectionId,
    token.clientId,
    token.providerGrantId,
    token.consentVersion,
    [...token.scopes].sort(),
    input.direction === "sent" ? "bot_requests:create:sent" : "bot_requests:read",
    input.view,
    input.limit,
    // an overnight (oldest-first) cursor never continues the default list, and vice versa.
    ...(input.mode ? [input.mode] : []),
  ]);
  return base64(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(raw))));
}
export async function encodeBotRequestCursor(
  secret: string,
  token: VerifiedBotToken,
  input: BotRequestCursorInput,
  last: { at: string; id: string },
) {
  const payload = base64(encoder.encode(JSON.stringify({
    v: 1,
    at: last.at,
    id: last.id,
    expires: Math.floor(Date.now() / 1000) + 900,
    context: await requestContext(token, input),
  })));
  const signature = base64(new Uint8Array(await crypto.subtle.sign("HMAC", await key(secret), encoder.encode(payload))));
  return payload + "." + signature;
}
export async function decodeBotRequestCursor(
  secret: string,
  token: VerifiedBotToken,
  input: BotRequestCursorInput,
): Promise<{ at: string; id: string } | null> {
  if (input.cursor === undefined) return null;
  try {
    if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(input.cursor) || input.cursor.length > 2048) throw new Error();
    const [payload, signature] = input.cursor.split(".");
    if (!(await crypto.subtle.verify("HMAC", await key(secret), bytes(signature), encoder.encode(payload)))) throw new Error();
    const value = JSON.parse(new TextDecoder().decode(bytes(payload)));
    if (
      value.v !== 1 || !Number.isSafeInteger(value.expires) || value.expires <= Date.now() / 1000 ||
      value.context !== (await requestContext(token, input)) || typeof value.at !== "string" || !REQUEST_AT.test(value.at) ||
      typeof value.id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value.id)
    ) throw new Error();
    return { at: value.at, id: value.id };
  } catch {
    throw new InvalidBotCursor();
  }
}

export const encodeBotDocumentCursor = (secret: string, token: VerifiedBotToken, input: DocumentListInput, lastId: string) =>
  encodeBotCursor(secret, token, input, lastId, "documents:read");
export const decodeBotDocumentCursor = (secret: string, token: VerifiedBotToken, input: DocumentListInput) =>
  decodeBotCursor(secret, token, input, "documents:read");
