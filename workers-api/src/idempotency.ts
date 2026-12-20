import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import { emitProductEvents, type PendingProductEvent } from "./events.ts";
import { json } from "./http.ts";

export const IDEMPOTENCY_KEY_MAX_LENGTH = 255;
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
export const IDEMPOTENCY_REPLAYED_HEADER = "idempotent-replayed";

// Canonical JSON (object keys sorted recursively) so a resend of the same
// payload fingerprints identically regardless of property order, while a
// different payload or different array order produces a different fingerprint.
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.keys(value as Record<string, unknown>)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export function requestFingerprint(input: unknown): string {
  return createHash("sha256").update(canonicalJson(input)).digest("hex");
}

export type StoredIdempotentResponse = {
  status: number;
  body: string;
  method: string;
  path: string;
  fingerprint: string;
  createdAt: Date;
};

export type IdempotentRecord = {
  key: string;
  method: string;
  path: string;
  fingerprint: string;
  status: number;
  body: string;
};

export async function findIdempotentResponse(
  client: PoolClient,
  userId: string,
  key: string,
): Promise<StoredIdempotentResponse | null> {
  const { rows } = await client.query(
    "SELECT status, body, method, path, fingerprint, created_at FROM idempotency_keys WHERE user_id = $1::bigint AND key = $2",
    [userId, key],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    status: Number(row.status),
    body: String(row.body),
    method: String(row.method),
    path: String(row.path),
    fingerprint: String(row.fingerprint),
    createdAt: new Date(row.created_at),
  };
}

export async function saveIdempotentResponse(
  client: PoolClient,
  userId: string,
  record: IdempotentRecord,
): Promise<boolean> {
  const { rows } = await client.query(
    `INSERT INTO idempotency_keys (user_id, key, method, path, fingerprint, status, body)
     VALUES ($1::bigint, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (user_id, key) DO UPDATE
       SET method = EXCLUDED.method, path = EXCLUDED.path, fingerprint = EXCLUDED.fingerprint,
           status = EXCLUDED.status, body = EXCLUDED.body, created_at = now()
       WHERE idempotency_keys.created_at < now() - interval '24 hours'
     RETURNING user_id`,
    [userId, record.key, record.method, record.path, record.fingerprint, record.status, record.body],
  );
  return rows.length > 0;
}

function fresh(stored: StoredIdempotentResponse, now: number): boolean {
  return now - stored.createdAt.getTime() < IDEMPOTENCY_TTL_MS;
}

function sameRequest(stored: StoredIdempotentResponse, request: { method: string; path: string; fingerprint: string }): boolean {
  return stored.method === request.method && stored.path === request.path && stored.fingerprint === request.fingerprint;
}

const JSON_CONTENT_TYPE = "application/json; charset=utf-8";

function replayedResponse(stored: StoredIdempotentResponse): Response {
  return new Response(stored.body, {
    status: stored.status,
    headers: { "content-type": JSON_CONTENT_TYPE, [IDEMPOTENCY_REPLAYED_HEADER]: "true" },
  });
}

function conflictResponse(): Response {
  return json(
    { error: { code: "idempotency_key_reused", message: "Idempotency-Key was already used with a different request" } },
    409,
  );
}

export type IdempotentRequest = { method: string; path: string; fingerprint: string };

export type IdempotentCreateResult = {
  status: number;
  body: string;
  events?: PendingProductEvent[];
};

/**
 * Runs `create` at most once per (user, key). The whole cycle — claim check,
 * business create, and response save — runs inside a single transaction that
 * first takes a transaction-scoped advisory lock on (user_id, key), so a
 * concurrent same-key request blocks until the winner commits and then
 * replays the stored response instead of creating a second resource. Because
 * the create and the save commit atomically, a save failure can never leave
 * an untracked row behind.
 *
 * `create` MUST be transaction-safe: it runs inside the caller's transaction
 * and must not issue its own BEGIN/COMMIT (use the *InTransaction variants).
 * Thrown errors abort the transaction (nothing is stored, the key stays
 * retryable); a stored success replays only for an identical method, path,
 * and payload fingerprint — a key reused for a different request gets 409.
 */
export async function runIdempotentCreate(
  client: PoolClient,
  userId: string,
  request: { key: string } & IdempotentRequest,
  create: () => Promise<IdempotentCreateResult>,
  now: () => number = () => Date.now(),
): Promise<Response> {
  await client.query("BEGIN");
  try {
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1 || '/' || $2, 0))",
      [userId, request.key],
    );

    const stored = await findIdempotentResponse(client, userId, request.key);
    if (stored && fresh(stored, now())) {
      await client.query("ROLLBACK");
      return sameRequest(stored, request) ? replayedResponse(stored) : conflictResponse();
    }

    const created = await create();
    if (created.status < 200 || created.status >= 300) {
      await client.query("ROLLBACK");
      return new Response(created.body, {
        status: created.status,
        headers: { "content-type": JSON_CONTENT_TYPE },
      });
    }

    const saved = await saveIdempotentResponse(client, userId, { ...request, ...created });
    if (!saved) {
      // Unreachable under the advisory lock unless another writer slipped in
      // through a lock-hash collision — roll back our create and defer to the
      // stored winner rather than leaving a duplicate resource.
      await client.query("ROLLBACK");
      const raced = await findIdempotentResponse(client, userId, request.key);
      if (raced && fresh(raced, now()) && sameRequest(raced, request)) return replayedResponse(raced);
      return conflictResponse();
    }

    await client.query("COMMIT");
    if (created.events) await emitProductEvents(client, userId, created.events);
    return new Response(created.body, {
      status: created.status,
      headers: { "content-type": JSON_CONTENT_TYPE },
    });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  }
}
