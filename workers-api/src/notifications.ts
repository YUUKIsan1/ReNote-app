import type { PoolClient, QueryResultRow } from "pg";

export class NotificationNotFoundError extends Error {
  constructor(id: string) {
    super(`Couldn't find Notification with 'id'=${id}`);
    this.name = "NotificationNotFoundError";
  }
}

function iso(value: unknown): string {
  const date = value instanceof Date ? value : new Date(String(value));
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function presentCta(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return Object.keys(value).length === 0 ? null : value;
}

function notificationPayload(row: QueryResultRow) {
  return {
    id: String(row.id), kind: row.kind, title: row.title, body: row.body,
    created_at: iso(row.created_at), is_read: row.is_read, cta: presentCta(row.cta),
  };
}

export async function queryNotifications(client: PoolClient, userId: string) {
  const preference = await client.query(
    "SELECT notifications_enabled FROM users WHERE id = $1::bigint LIMIT 1", [userId],
  );
  if (preference.rows[0]?.notifications_enabled !== true) return { notifications: [] };

  const result = await client.query(`
    SELECT id, kind, title, body, created_at, is_read, cta
    FROM notifications
    WHERE user_id = $1::bigint
    ORDER BY created_at DESC LIMIT 50`, [userId]);
  return { notifications: result.rows.map(notificationPayload) };
}

export async function updateNotificationReadState(client: PoolClient, userId: string, id: string, isRead: boolean) {
  const result = await client.query(`
    UPDATE notifications
    SET is_read = $3::boolean, updated_at = CURRENT_TIMESTAMP
    WHERE id = $1::bigint AND user_id = $2::bigint
    RETURNING id, kind, title, body, created_at, is_read, cta`, [id, userId, isRead]);
  if (!result.rows[0]) throw new NotificationNotFoundError(id);
  return { notification: notificationPayload(result.rows[0]) };
}

export async function markAllNotificationsRead(client: PoolClient, userId: string) {
  await client.query(`
    UPDATE notifications SET is_read = TRUE, updated_at = CURRENT_TIMESTAMP
    WHERE user_id = $1::bigint AND is_read = FALSE`, [userId]);
}

export async function deleteNotification(client: PoolClient, userId: string, id: string) {
  const result = await client.query(`
    DELETE FROM notifications
    WHERE id = $1::bigint AND user_id = $2::bigint
    RETURNING id`, [id, userId]);
  if (!result.rows[0]) throw new NotificationNotFoundError(id);
}
