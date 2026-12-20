import type { PoolClient, QueryResultRow } from "pg";
import { base64UrlDecode, deliverWebPush, validatePushEndpoint, WebPushEndpointRejectedError, WebPushSubscriptionGoneError, type FetchLike } from "./web-push.ts";
import type { Env } from "./types.ts";

export class PushSubscriptionNotFoundError extends Error {
  constructor(id: string) {
    super(`Couldn't find PushSubscription with 'id'=${id}`);
    this.name = "PushSubscriptionNotFoundError";
  }
}

export class PushSubscriptionValidationError extends Error {}

const MAX_SUBSCRIPTIONS_PER_USER = 10;
const P256DH_PUBLIC_KEY_BYTES = 65;
const AUTH_SECRET_BYTES = 16;

const TEST_PAYLOAD = {
  title: "テスト通知",
  body: "ReNote のプッシュ通知が届いています",
  url: "/settings",
};

function iso(value: unknown): string {
  const date = value instanceof Date ? value : new Date(String(value));
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function serialize(row: QueryResultRow) {
  return {
    id: Number(row.id),
    endpoint: row.endpoint,
    created_at: iso(row.created_at),
  };
}

export async function queryPushSubscriptions(client: PoolClient, userId: string) {
  const result = await client.query(
    `SELECT id, endpoint, created_at FROM push_subscriptions
     WHERE user_id = $1::bigint ORDER BY created_at`,
    [userId],
  );
  return { subscriptions: result.rows.map(serialize) };
}

export async function upsertPushSubscription(client: PoolClient, userId: string, input: unknown) {
  const subscription = input && typeof input === "object" && !Array.isArray(input)
    ? input as Record<string, unknown>
    : null;
  if (!subscription) {
    throw new PushSubscriptionValidationError("param is missing or the value is empty: subscription");
  }
  const rawEndpoint = String(subscription.endpoint ?? "").trim();
  if (!rawEndpoint) throw new PushSubscriptionValidationError("endpoint を指定してください");
  let endpoint: string;
  try {
    endpoint = validatePushEndpoint(rawEndpoint);
  } catch {
    throw new PushSubscriptionValidationError("endpoint は対応するプッシュプロバイダの https URL を指定してください");
  }
  const keys = subscription.keys && typeof subscription.keys === "object" && !Array.isArray(subscription.keys)
    ? subscription.keys as Record<string, unknown>
    : null;
  const p256dh = String(keys?.p256dh ?? "").trim();
  const auth = String(keys?.auth ?? "").trim();
  if (!p256dh || !auth) {
    throw new PushSubscriptionValidationError("keys.p256dh と keys.auth を指定してください");
  }
  let p256dhBytes: Uint8Array;
  let authBytes: Uint8Array;
  try {
    p256dhBytes = base64UrlDecode(p256dh);
    authBytes = base64UrlDecode(auth);
  } catch {
    throw new PushSubscriptionValidationError("keys.p256dh と keys.auth は base64url 形式で指定してください");
  }
  if (p256dhBytes.length !== P256DH_PUBLIC_KEY_BYTES || p256dhBytes[0] !== 0x04 || authBytes.length !== AUTH_SECRET_BYTES) {
    throw new PushSubscriptionValidationError("keys.p256dh と keys.auth の形式が正しくありません");
  }
  // The count check and the insert must be serialized per user: without the
  // advisory lock two concurrent registrations can both count below the cap
  // and both insert. pg_advisory_xact_lock (not a plain transaction) is what
  // actually prevents the interleaving.
  await client.query("BEGIN");
  try {
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1::text))", [`push_subscriptions:${userId}`]);
    const count = await client.query(
      "SELECT COUNT(*)::int AS count FROM push_subscriptions WHERE user_id = $1::bigint AND endpoint <> $2",
      [userId, endpoint],
    );
    if (Number(count.rows[0]?.count ?? 0) >= MAX_SUBSCRIPTIONS_PER_USER) {
      throw new PushSubscriptionValidationError(`プッシュ通知の登録は1アカウント${MAX_SUBSCRIPTIONS_PER_USER}件までです`);
    }
    const result = await client.query(
      `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, created_at, updated_at)
       VALUES ($1::bigint, $2, $3, $4, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
       ON CONFLICT (endpoint) DO UPDATE SET
         user_id = EXCLUDED.user_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth,
         updated_at = CURRENT_TIMESTAMP
       RETURNING id, endpoint, created_at`,
      [userId, endpoint, p256dh, auth],
    );
    await client.query("COMMIT");
    return { subscription: serialize(result.rows[0]) };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  }
}

export async function deletePushSubscription(client: PoolClient, userId: string, id: string) {
  const result = await client.query(
    "DELETE FROM push_subscriptions WHERE id = $1::bigint AND user_id = $2::bigint RETURNING id",
    [id, userId],
  );
  if (!result.rows[0]) throw new PushSubscriptionNotFoundError(id);
}

export async function sendTestPushDeliveries(
  client: PoolClient,
  userId: string,
  env: Env,
  fetchImpl?: FetchLike,
): Promise<{ delivered: number; failed: number }> {
  const subscriptions = await client.query(
    "SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = $1::bigint",
    [userId],
  );
  let delivered = 0;
  let failed = 0;
  for (const subscription of subscriptions.rows) {
    try {
      await deliverWebPush(env, {
        endpoint: subscription.endpoint,
        p256dh: subscription.p256dh,
        auth: subscription.auth,
      }, TEST_PAYLOAD, fetchImpl);
      delivered += 1;
    } catch (error) {
      failed += 1;
      if (error instanceof WebPushSubscriptionGoneError || error instanceof WebPushEndpointRejectedError) {
        await client.query("DELETE FROM push_subscriptions WHERE id = $1::bigint", [subscription.id]);
      }
    }
  }
  return { delivered, failed };
}
