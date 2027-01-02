import { botVisibility } from "./bot-visibility.ts";
import { inspectReferenceLines } from "../../shared/bot-references.ts";
import { accountContext } from "./bot-connections.ts";
import { withBotManagementDb } from "./bot-management-db.ts";
import { botRequestOvernightEnabled } from "./bot-requests.ts";
import { overnightWake } from "./bot-request-webhook.ts";
import type { WakeContext } from "./bot-request-wake.ts";
import type { BotOAuthNamespace, Env } from "./types.ts";
import type { PoolClient } from "pg";

export const OVERNIGHT_CRON = "5 18 * * *";

export async function countOvernightRequests(client: Pick<PoolClient, "query">, subject: string, connectionId: string): Promise<number> {
  await client.query("BEGIN");
  try {
    await client.query("SET LOCAL statement_timeout='2000ms'; SET LOCAL lock_timeout='2000ms'");
    const userId = await accountContext(client, subject, true);
    await client.query(
      "SELECT set_config('renote.bot_request_actor','bot',true), set_config('renote.bot_connection_id',$1,true)",
      [connectionId],
    );
    const visible = await botVisibility(client);
    const result = await client.query<{ instruction: string }>(
      `SELECT r.instruction
       FROM bot_requests r JOIN bot_connections c ON c.id=r.connection_id
         AND c.user_id=r.user_id AND c.supabase_subject=r.supabase_subject
       WHERE r.user_id=$1::bigint AND r.supabase_subject=$2::uuid AND r.connection_id=$3::uuid
         AND c.revoked_at IS NULL AND c.expires_at>clock_timestamp()
         AND c.scopes @> ARRAY['bot_requests:read']::text[]
         ${visible.request("r")} AND r.state='pending' AND r.request_mode='overnight' AND r.expires_at>clock_timestamp()`,
      [userId, subject, connectionId],
    );
    await client.query("COMMIT");
    return result.rows.filter(row => !inspectReferenceLines(row.instruction).needsEdit).length;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

// Reserve before delivery. A lost response or failed POST must never trigger another send.
async function claimNight(namespace: BotOAuthNamespace, scheduledTime: number): Promise<boolean> {
  const night = Math.floor((scheduledTime + 9 * 3_600_000) / 86_400_000);
  const object = namespace.get(namespace.idFromName("cron:bot-request-overnight"));
  const result = await object.fetch(new Request("https://state.internal/internal/overnight-wake", {
    method: "POST", body: JSON.stringify(night),
  }));
  if (result.status === 409) return false;
  if (result.status !== 201) throw new Error("reservation failed");
  return true;
}

export function scheduleOvernightWake(scheduledTime: number, env: Env, ctx: WakeContext): void {
  if (!botRequestOvernightEnabled(env)) return;
  const wake = overnightWake(env);
  const namespace = env.BOT_OAUTH_STATE;
  if (!wake || !namespace) return;

  const run = async () => {
    const pending = await withBotManagementDb(env, client => countOvernightRequests(client, wake.subject, wake.connectionId));
    if (!Number.isSafeInteger(pending) || pending <= 0) return;
    if (!(await claimNight(namespace, scheduledTime))) return;
    if (await wake.notify(pending) !== "accepted") console.error("[bot-overnight-wake] delivery failed");
  };
  ctx.waitUntil(run().catch(() => { console.error("[bot-overnight-wake] job failed"); }));
}
