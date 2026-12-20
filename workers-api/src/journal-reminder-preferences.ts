import type { PoolClient, QueryResultRow } from "pg";

export class JournalReminderPreferenceRequestError extends Error {}

function payload(row: QueryResultRow) {
  return { reminder: { enabled: row.journal_reminder_enabled, time: row.journal_reminder_time } };
}

function railsBoolean(value: unknown): boolean | null {
  if (value == null) return null;
  if (value === false || value === 0) return false;
  if (typeof value === "string" && ["0", "f", "false", "off"].includes(value.toLowerCase())) return false;
  return true;
}

export async function queryJournalReminderPreference(client: PoolClient, userId: string) {
  const result = await client.query(`SELECT journal_reminder_enabled, journal_reminder_time
    FROM users WHERE id = $1::bigint LIMIT 1`, [userId]);
  return payload(result.rows[0]);
}

export async function updateJournalReminderPreference(
  client: PoolClient,
  userId: string,
  input: { enabled?: unknown; time?: unknown },
) {
  const hasEnabled = Object.hasOwn(input, "enabled");
  const hasTime = Object.hasOwn(input, "time");
  if (!hasEnabled && !hasTime) {
    throw new JournalReminderPreferenceRequestError("reminder.enabled または reminder.time を指定してください");
  }
  const time = hasTime ? String(input.time ?? "") : null;
  if (hasTime && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time!)) {
    throw new JournalReminderPreferenceRequestError("時刻はHH:MM形式で指定してください");
  }
  const result = await client.query(`UPDATE users SET
      journal_reminder_enabled = CASE WHEN $4::boolean THEN $2::boolean ELSE journal_reminder_enabled END,
      journal_reminder_time = CASE WHEN $5::boolean THEN $3::text ELSE journal_reminder_time END,
      updated_at = CURRENT_TIMESTAMP
    WHERE id = $1::bigint
    RETURNING journal_reminder_enabled, journal_reminder_time`,
  [userId, hasEnabled ? railsBoolean(input.enabled) : null, time, hasEnabled, hasTime]);
  return payload(result.rows[0]);
}
