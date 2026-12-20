import { Pool, type PoolClient } from "pg";
import { deliverReminders, type ReminderNotification } from "./event-reminders.ts";
import { WORKER_PG_POOL_OPTIONS } from "./projects.ts";
import type { Env } from "./types.ts";
import type { FetchLike } from "./web-push.ts";

type ScheduledController = { scheduledTime: number };
type ExecutionContext = { waitUntil(promise: Promise<unknown>): void };
type ReminderRunResult = { inserted: number; delivered: number; failed: number };
type ReminderRunner = (env: Env, now: Date, fetchImpl?: FetchLike) => Promise<ReminderRunResult>;
type ReminderLogEntry = {
  event: "journal_reminder_cron.completed" | "journal_reminder_cron.failed";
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

const JOURNAL_REMINDER_TITLE = "今日の記録を振り返る";
const JOURNAL_REMINDER_BODY = "一行だけでも、今の気づきを残しておきましょう。";
const JOURNAL_REMINDER_URL = "/journal";

export async function insertJournalReminders(
  client: Pick<PoolClient, "query">,
  now: Date,
): Promise<{ inserted: number; notifications: ReminderNotification[] }> {
  const result = await client.query(
    `INSERT INTO notifications (user_id, kind, title, body, cta, is_read, created_at, updated_at)
     SELECT u.id, 'journal_reminder', '今日の記録を振り返る',
       '一行だけでも、今の気づきを残しておきましょう。',
       '{"label":"ジャーナルを開く","href":"/journal"}'::jsonb, FALSE,
       clock.utc_now, clock.utc_now
     FROM users u
     CROSS JOIN (
       SELECT $1::timestamptz AT TIME ZONE 'UTC' AS utc_now,
         $1::timestamptz AT TIME ZONE 'Asia/Tokyo' AS local_now
     ) clock
     WHERE u.journal_reminder_enabled = TRUE
       AND u.notifications_enabled = TRUE
       AND u.journal_reminder_time <= to_char(clock.local_now, 'HH24:MI')
       AND NOT EXISTS (
         SELECT 1 FROM journal_entries je
         WHERE je.user_id = u.id AND je.entry_date = clock.local_now::date
       )
     ON CONFLICT DO NOTHING
     RETURNING user_id::text AS user_id`,
    [now],
  );
  const notifications: ReminderNotification[] = result.rows.map((row: { user_id: string }) => ({
    userId: row.user_id,
    title: JOURNAL_REMINDER_TITLE,
    body: JOURNAL_REMINDER_BODY,
    url: JOURNAL_REMINDER_URL,
  }));
  return { inserted: notifications.length, notifications };
}

export async function runJournalReminders(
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
      const { inserted, notifications } = await insertJournalReminders(client, now);
      const { delivered, failed } = await deliverReminders(client, env, notifications, fetchImpl);
      return { inserted, delivered, failed };
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}

export function scheduleJournalReminders(
  controller: ScheduledController,
  env: Env,
  ctx: ExecutionContext,
  runner: ReminderRunner = runJournalReminders,
  logger: ReminderLogger = console,
): void {
  const now = new Date(controller.scheduledTime);
  const scheduledAt = now.toISOString();
  ctx.waitUntil(
    runner(env, now)
      .then(({ inserted, delivered, failed }) => {
        logger.info({
          event: "journal_reminder_cron.completed",
          scheduled_at: scheduledAt,
          inserted,
          delivered,
          failed,
        });
      })
      .catch((error: unknown) => {
        logger.error({
          event: "journal_reminder_cron.failed",
          scheduled_at: scheduledAt,
          error_type: error instanceof Error ? "Error" : "UnknownError",
        });
        throw error;
      }),
  );
}
