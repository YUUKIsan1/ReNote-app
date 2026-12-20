import { Pool, type PoolClient } from "pg";
import { WORKER_PG_POOL_OPTIONS } from "./projects.ts";
import { deliverWebPush, webPushConfigured, WebPushEndpointRejectedError, WebPushSubscriptionGoneError, type FetchLike } from "./web-push.ts";
import type { Env } from "./types.ts";

type ScheduledController = { scheduledTime: number };
type ExecutionContext = { waitUntil(promise: Promise<unknown>): void };
type ReminderRunner = (env: Env, now: Date) => Promise<ReminderRunResult>;
type ReminderRunResult = { inserted: number; delivered: number; failed: number };
type ReminderLogEntry = {
  event: "event_reminder_cron.completed" | "event_reminder_cron.failed";
  scheduled_at: string;
  inserted?: number;
  delivered?: number;
  failed?: number;
  error_type?: string;
};
type ReminderLogger = {
  info(entry: ReminderLogEntry): void;
  error(entry: ReminderLogEntry): void;
};

// Mirrors EventReminderNotificationJob: notify within [now - 60min, now + 10min].
const REMIND_BEFORE_MS = 10 * 60 * 1000;
const LATE_GRACE_MS = 60 * 60 * 1000;

const EVENT_CTA = { label: "カレンダーを見る", href: "/calendar" };
const TASK_CTA = { label: "今日を見る", href: "/dashboard" };

export type ReminderNotification = {
  userId: string;
  title: string;
  body: string;
  url: string;
};

export async function generateEventReminders(
  client: Pick<PoolClient, "query">,
  now: Date,
): Promise<ReminderNotification[]> {
  const windowStart = new Date(now.getTime() - LATE_GRACE_MS);
  const windowEnd = new Date(now.getTime() + REMIND_BEFORE_MS);
  const notifications: ReminderNotification[] = [];

  const events = await client.query(
    `SELECT e.id::text AS id, e.user_id::text AS user_id, e.title,
       to_char(e.start_at AT TIME ZONE 'Asia/Tokyo', 'HH24:MI') AS start_hhmm
     FROM calendar_events e
     WHERE e.reminder_sent_at IS NULL AND e.start_at >= $1 AND e.start_at <= $2
     ORDER BY e.start_at`,
    [windowStart, windowEnd],
  );
  for (const event of events.rows) {
    const recipients = await client.query(
      `SELECT u.id::text AS id FROM users u
       WHERE u.notifications_enabled = TRUE AND (
         u.id = $2::bigint OR EXISTS (
           SELECT 1 FROM calendar_event_participants p
           WHERE p.calendar_event_id = $1::bigint
             AND p.user_id = u.id AND p.response_status = 'accepted'
         )
       )`,
      [event.id, event.user_id],
    );
    if (recipients.rows.length === 0) continue;
    // Conditional mark prevents double-notify if the Rails job is also running.
    const marked = await client.query(
      "UPDATE calendar_events SET reminder_sent_at = $2 WHERE id = $1::bigint AND reminder_sent_at IS NULL",
      [event.id, now],
    );
    if ((marked.rowCount ?? 0) !== 1) continue;
    const title = "まもなく予定の時間です";
    const body = `「${event.title}」が ${event.start_hhmm} に始まります`;
    for (const recipient of recipients.rows) {
      await client.query(
        `INSERT INTO notifications (user_id, kind, title, body, cta, is_read, created_at, updated_at)
         VALUES ($1::bigint, 'event_reminder', $2, $3, $4::jsonb, FALSE, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
        [recipient.id, title, body, JSON.stringify(EVENT_CTA)],
      );
      notifications.push({ userId: recipient.id, title, body, url: EVENT_CTA.href });
    }
  }

  const tasks = await client.query(
    `SELECT t.id::text AS id, t.user_id::text AS user_id, t.title,
       to_char(t.scheduled_at AT TIME ZONE 'Asia/Tokyo', 'HH24:MI') AS due_hhmm
     FROM tasks t
     WHERE t.reminder_sent_at IS NULL AND t.status IN ('pending', 'in_progress')
       AND t.scheduled_at >= $1 AND t.scheduled_at <= $2
     ORDER BY t.scheduled_at`,
    [windowStart, windowEnd],
  );
  for (const task of tasks.rows) {
    const recipient = await client.query(
      "SELECT id::text AS id FROM users WHERE id = $1::bigint AND notifications_enabled = TRUE",
      [task.user_id],
    );
    if (!recipient.rows[0]) continue;
    const marked = await client.query(
      "UPDATE tasks SET reminder_sent_at = $2 WHERE id = $1::bigint AND reminder_sent_at IS NULL",
      [task.id, now],
    );
    if ((marked.rowCount ?? 0) !== 1) continue;
    const title = "タスクの予定時刻になりました";
    const body = `「${task.title}」が ${task.due_hhmm} に予定されています`;
    await client.query(
      `INSERT INTO notifications (user_id, kind, title, body, cta, is_read, created_at, updated_at)
       VALUES ($1::bigint, 'task_reminder', $2, $3, $4::jsonb, FALSE, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [recipient.rows[0].id, title, body, JSON.stringify(TASK_CTA)],
    );
    notifications.push({
      userId: recipient.rows[0].id,
      title,
      body,
      url: TASK_CTA.href,
    });
  }

  return notifications;
}

export async function deliverReminders(
  client: Pick<PoolClient, "query">,
  env: Env,
  notifications: ReminderNotification[],
  fetchImpl?: FetchLike,
): Promise<{ delivered: number; failed: number }> {
  if (!webPushConfigured(env) || notifications.length === 0) return { delivered: 0, failed: 0 };
  const userIds = [...new Set(notifications.map((notification) => notification.userId))];
  const subscriptions = await client.query(
    `SELECT id::text AS id, user_id::text AS user_id, endpoint, p256dh, auth
     FROM push_subscriptions WHERE user_id = ANY($1::bigint[])`,
    [userIds],
  );
  const byUser = new Map<string, typeof subscriptions.rows>();
  for (const subscription of subscriptions.rows) {
    const list = byUser.get(subscription.user_id) ?? [];
    list.push(subscription);
    byUser.set(subscription.user_id, list);
  }

  let delivered = 0;
  let failed = 0;
  for (const notification of notifications) {
    for (const subscription of byUser.get(notification.userId) ?? []) {
      try {
        await deliverWebPush(env, {
          endpoint: subscription.endpoint,
          p256dh: subscription.p256dh,
          auth: subscription.auth,
        }, { title: notification.title, body: notification.body, url: notification.url }, fetchImpl);
        delivered += 1;
      } catch (error) {
        failed += 1;
        if (error instanceof WebPushSubscriptionGoneError || error instanceof WebPushEndpointRejectedError) {
          await client.query("DELETE FROM push_subscriptions WHERE id = $1::bigint", [subscription.id]);
        }
      }
    }
  }
  return { delivered, failed };
}

export async function runEventReminders(
  env: Env,
  now: Date,
  fetchImpl?: FetchLike,
): Promise<ReminderRunResult> {
  if (!env.HYPERDRIVE_WRITER?.connectionString) throw new Error("HYPERDRIVE_WRITER is required for scheduled jobs");
  const pool = new Pool({
    connectionString: env.HYPERDRIVE_WRITER.connectionString,
    ...WORKER_PG_POOL_OPTIONS,
    max: 1,
  });
  try {
    const client = await pool.connect();
    try {
      const notifications = await generateEventReminders(client, now);
      const { delivered, failed } = await deliverReminders(client, env, notifications, fetchImpl);
      return { inserted: notifications.length, delivered, failed };
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}

export function scheduleEventReminders(
  controller: ScheduledController,
  env: Env,
  ctx: ExecutionContext,
  runner: ReminderRunner = runEventReminders,
  logger: ReminderLogger = console,
): void {
  const now = new Date(controller.scheduledTime);
  const scheduledAt = now.toISOString();
  ctx.waitUntil(
    runner(env, now)
      .then(({ inserted, delivered, failed }) => {
        logger.info({
          event: "event_reminder_cron.completed",
          scheduled_at: scheduledAt,
          inserted,
          delivered,
          failed,
        });
      })
      .catch((error: unknown) => {
        logger.error({
          event: "event_reminder_cron.failed",
          scheduled_at: scheduledAt,
          error_type: error instanceof Error ? "Error" : "UnknownError",
        });
        throw error;
      }),
  );
}
