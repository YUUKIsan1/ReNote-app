import { Pool, type PoolClient } from "pg";
import { DatabaseUnavailableError, WORKER_PG_POOL_OPTIONS } from "./db.ts";
import type { Env } from "./types.ts";

export type QueryClient = Pick<PoolClient, "query">;

export const PRODUCT_EVENT_MAX_BATCH = 20;
const PRODUCT_EVENT_MAX_PROPERTIES_BYTES = 2_048;
const PRODUCT_EVENT_MAX_SKEW_MS = 5 * 60 * 1000;

// First-party telemetry: IDs, state, timestamps, surface only — never content.
const EVENT_PROPERTY_KEYS: Record<string, readonly string[]> = {
  user_registered: ["source"],
  project_created: ["project_id"],
  next_action_set: ["project_id", "task_id"],
  project_revisited: ["project_id"],
  task_completed: ["project_id", "task_id"],
  document_saved: ["project_id", "document_id", "save_kind"],
  memo_captured: ["memo_id"],
  memo_connected: ["memo_id", "task_id", "project_id"],
  resume_card_viewed: ["project_id", "card_id"],
  resume_started: ["project_id", "card_id"],
  resume_brief_shown: ["brief_id"],
  resume_brief_accepted: ["brief_id"],
  resume_brief_edited: ["brief_id"],
  resume_brief_dismissed: ["brief_id"],
  plan_limit_viewed: ["source"],
  checkout_started: ["plan"],
  subscription_started: ["plan"],
  subscription_cancelled: ["plan"],
};

const EVENT_NAMES = new Set(Object.keys(EVENT_PROPERTY_KEYS));
const SURFACES = new Set(["web", "ios", "worker"]);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Value contract per event+key: ids are serial bigints, card_id is
// "<project_id>:<kind>" using only the kinds home-resume.ts resolves, and the
// remaining keys are finite enums. Anything else is content-shaped and drops.
// Extend the enum only in the PR that adds the emit site for the new value.
// frontend/src/lib/product-events/contract.ts mirrors this map.
const ID_VALUE_PATTERN = /^\d{1,19}$/;
const CARD_ID_PATTERN = /^\d{1,19}:(scheduled_task|in_progress_task|last_opened|suggested_memos|remaining)$/;
const ENUM_PROPERTY_VALUES: Record<string, Record<string, readonly string[]>> = {
  user_registered: { source: ["web", "ios", "google", "email"] },
  document_saved: { save_kind: ["content", "metadata"] },
  plan_limit_viewed: { source: ["settings", "home", "task_limit", "banner"] },
  checkout_started: { plan: ["free", "pro"] },
  subscription_started: { plan: ["free", "pro"] },
  subscription_cancelled: { plan: ["free", "pro"] },
};

function propertyValueAllowed(event: string, key: string, value: string): boolean {
  const enumValues = ENUM_PROPERTY_VALUES[event]?.[key];
  if (enumValues) return enumValues.includes(value);
  if (key === "card_id") return CARD_ID_PATTERN.test(value);
  // *_id keys (and brief_id, which has no emit site yet) stay serial-bigint.
  return ID_VALUE_PATTERN.test(value);
}

export interface ProductEventInsert {
  userId: string | null;
  anonymousId: string | null;
  event: string;
  occurredAt: string;
  surface: string;
  properties: Record<string, string>;
}

function isScalarProperty(value: unknown): value is string | number | boolean {
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}

// Keeps only allowlisted keys whose scalar values match the key's expected
// format; drops anything that could carry content.
export function sanitizeProperties(event: string, raw: unknown): Record<string, string> {
  const allowed = EVENT_PROPERTY_KEYS[event] ?? [];
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const key of allowed) {
    const value = (raw as Record<string, unknown>)[key];
    if (value == null) continue;
    if (!isScalarProperty(value)) continue;
    const text = String(value);
    if (text.length > 128) continue;
    if (!propertyValueAllowed(event, key, text)) continue;
    out[key] = text;
  }
  if (JSON.stringify(out).length > PRODUCT_EVENT_MAX_PROPERTIES_BYTES) return {};
  return out;
}

export function normalizeEvent(raw: unknown, now: Date = new Date()): { event: string; occurredAt: string; surface: string; properties: Record<string, string> } | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const input = raw as Record<string, unknown>;
  const event = typeof input.event === "string" ? input.event : "";
  if (!EVENT_NAMES.has(event)) return null;
  const surface = typeof input.surface === "string" ? input.surface : "";
  if (!SURFACES.has(surface)) return null;

  let occurred = now;
  const rawAt = typeof input.occurred_at === "string" ? Date.parse(input.occurred_at) : Number.NaN;
  if (!Number.isNaN(rawAt) && Math.abs(now.getTime() - rawAt) <= PRODUCT_EVENT_MAX_SKEW_MS) {
    occurred = new Date(rawAt);
  }

  return { event, occurredAt: occurred.toISOString(), surface, properties: sanitizeProperties(event, input.properties) };
}

const INSERT_PRODUCT_EVENT_SQL = `INSERT INTO product_events (user_id, anonymous_id, event_name, occurred_at, surface, properties)
       VALUES ($1::bigint, $2::uuid, $3, $4::timestamptz, $5, $6::jsonb)`;

export async function insertProductEvents(
  client: QueryClient,
  params: { userId: string | null; anonymousId: string | null; events: unknown[]; timeoutMs?: number },
): Promise<number> {
  const now = new Date();
  const rows = params.events.slice(0, PRODUCT_EVENT_MAX_BATCH)
    .map((raw) => normalizeEvent(raw, now))
    .filter((row): row is NonNullable<typeof row> => row !== null);
  if (rows.length === 0) return 0;

  const anonymousId = params.anonymousId && UUID_PATTERN.test(params.anonymousId) ? params.anonymousId : null;
  for (const row of rows) {
    const values = [params.userId, anonymousId, row.event, row.occurredAt, row.surface, JSON.stringify(row.properties)];
    // pg honors per-query query_timeout at runtime though @types/pg omits it.
    const timedInsert = { text: INSERT_PRODUCT_EVENT_SQL, values, query_timeout: params.timeoutMs ?? 0 };
    await (params.timeoutMs ? client.query(timedInsert) : client.query(INSERT_PRODUCT_EVENT_SQL, values));
  }
  return rows.length;
}

export type PendingProductEvent = { name: string; properties: Record<string, string> };

export async function emitProductEvents(client: QueryClient, userId: string, events: PendingProductEvent[]) {
  for (const event of events) await emitProductEvent(client, userId, event.name, event.properties);
}

// Telemetry shares the write pool's 4s query_timeout by default; emit inserts
// get their own small budget so a slow product_events write cannot stretch the
// response of the write it accompanies.
export const PRODUCT_EVENT_EMIT_TIMEOUT_MS = 800;

// Server-side emit from write handlers: never lets telemetry break the main
// write — insert failures are logged and swallowed.
export async function emitProductEvent(
  client: QueryClient,
  userId: string,
  event: string,
  properties: Record<string, string>,
): Promise<void> {
  try {
    await insertProductEvents(client, {
      userId,
      anonymousId: null,
      events: [{ event, surface: "worker", properties }],
      timeoutMs: PRODUCT_EVENT_EMIT_TIMEOUT_MS,
    });
  } catch (error) {
    console.warn(`product_events emit failed for ${event}`, error);
  }
}

export function parseAnonymousId(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const raw = (body as Record<string, unknown>).anonymous_id;
  if (typeof raw !== "string" || !UUID_PATTERN.test(raw)) return null;
  return raw;
}

export function parseEvents(body: unknown): unknown[] | null {
  if (!body || typeof body !== "object") return null;
  const events = (body as Record<string, unknown>).events;
  if (!Array.isArray(events) || events.length === 0 || events.length > PRODUCT_EVENT_MAX_BATCH) return null;
  return events;
}

// Events endpoint writes without a users row when anonymous: resolve user
// only when authenticated, unlike withProjectWriter which always requires it.
export async function withEventWriter<T>(env: Env, subject: string | null, fn: (client: PoolClient, userId: string | null) => Promise<T>): Promise<T> {
  if (!env.HYPERDRIVE_WRITER?.connectionString) throw new DatabaseUnavailableError();
  const pool = new Pool({ connectionString: env.HYPERDRIVE_WRITER.connectionString, ...WORKER_PG_POOL_OPTIONS });
  try {
    const client = await pool.connect();
    try {
      let userId: string | null = null;
      if (subject) {
        const user = await client.query("SELECT id::text FROM users WHERE supabase_id = $1::uuid LIMIT 1", [subject]);
        userId = user.rows[0]?.id ?? null;
      }
      return await fn(client, userId);
    } finally { client.release(); }
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) throw error;
    throw new DatabaseUnavailableError();
  } finally { await pool.end(); }
}
