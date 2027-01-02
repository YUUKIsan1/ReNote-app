import type { PoolClient, QueryResultRow } from "pg";
import { ChannelNotFoundError } from "./channels.ts";

type FocusReadOptions = { channelSlug?: string; includeSummary: boolean };

export class FocusSessionNotFoundError extends Error {}
export class FocusSessionActiveConflictError extends Error {}
export class FocusSessionInvalidTransitionError extends Error {}
export class FocusSessionValidationError extends Error {
  details: Record<string, string[]>;
  constructor(details: Record<string, string[]>) { super("Validation failed"); this.details = details; }
}

function iso(value: unknown): string | null {
  return value == null ? null : (value instanceof Date ? value : new Date(String(value))).toISOString();
}

function sessionPayload(row: QueryResultRow, includeUser = false, includeTask = true) {
  const startedAt = new Date(row.started_at).getTime();
  const finishAt = row.status === "completed"
    ? new Date(row.ended_at).getTime()
    : row.status === "paused" ? new Date(row.paused_at).getTime() : new Date(row.current_at).getTime();
  const elapsed = row.status === "completed" ? Number(row.duration_seconds) : Math.max(
    Math.floor((finishAt - startedAt) / 1000) - Number(row.paused_seconds), 0,
  );
  const payload: Record<string, unknown> = {
    id: String(row.id), status: row.status, planned_seconds: Number(row.planned_seconds), elapsed_seconds: elapsed,
    started_at: iso(row.started_at), paused_at: iso(row.paused_at), ended_at: iso(row.ended_at),
    intention: row.channel_slug == null ? null : row.intention ?? null,
    channel: row.channel_slug == null ? null : {
      id: Number(row.channel_id), name: row.channel_name, slug: row.channel_slug, color: row.channel_color,
    },
    task: includeTask && row.task_id != null ? { id: String(row.task_id), title: row.task_title } : null,
  };
  if (includeUser) {
    const username = String(row.username ?? "");
    payload.user = {
      id: String(row.user_id), username, display_name: row.display_name,
      initials: [...username].slice(0, 2).join("").toUpperCase() || "U",
    };
  }
  return payload;
}

const SESSION_SELECT = `SELECT f.*, CURRENT_TIMESTAMP AS current_at,
  c.name AS channel_name, c.slug AS channel_slug, c.color AS channel_color,
  t.title AS task_title
  FROM focus_sessions f
  LEFT JOIN channels c ON c.id = f.channel_id
    AND (c.user_id = f.user_id OR EXISTS (
      SELECT 1 FROM channel_memberships cm WHERE cm.channel_id = c.id AND cm.user_id = f.user_id
    ))
  LEFT JOIN tasks t ON t.id = f.task_id`;

function tokyoDate(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(now);
}

function shiftDate(date: string, days: number): string {
  const shifted = new Date(`${date}T00:00:00Z`);
  shifted.setUTCDate(shifted.getUTCDate() + days);
  return shifted.toISOString().slice(0, 10);
}

async function focusSummary(client: PoolClient, userId: string, now: Date) {
  const today = tokyoDate(now);
  const tomorrow = shiftDate(today, 1);
  const weekStart = shiftDate(today, -6);
  const heatmapStart = shiftDate(today, -364);
  const totals = await client.query(`SELECT
    COALESCE(SUM(duration_seconds) FILTER (WHERE ended_at >= ($2::date::timestamp AT TIME ZONE 'Asia/Tokyo' AT TIME ZONE 'UTC') AND ended_at < ($3::date::timestamp AT TIME ZONE 'Asia/Tokyo' AT TIME ZONE 'UTC')), 0)::bigint AS today_seconds,
    COALESCE(SUM(duration_seconds) FILTER (WHERE ended_at >= ($4::date::timestamp AT TIME ZONE 'Asia/Tokyo' AT TIME ZONE 'UTC') AND ended_at <= ($5::timestamptz AT TIME ZONE 'UTC')), 0)::bigint AS week_seconds,
    COALESCE(SUM(duration_seconds), 0)::bigint AS total_seconds
    FROM focus_sessions WHERE user_id = $1::bigint AND status = 'completed'`, [userId, today, tomorrow, weekStart, now]);
  const grouped = await client.query(`SELECT
    (ended_at AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Tokyo')::date::text AS focus_date,
    SUM(duration_seconds)::bigint AS seconds
    FROM focus_sessions
    WHERE user_id = $1::bigint AND status = 'completed'
      AND ended_at >= ($2::date::timestamp AT TIME ZONE 'Asia/Tokyo' AT TIME ZONE 'UTC')
      AND ended_at <= ($3::timestamptz AT TIME ZONE 'UTC')
    GROUP BY focus_date ORDER BY focus_date`, [userId, heatmapStart, now]);
  const byDate = new Map(grouped.rows.map((row) => [String(row.focus_date), Number(row.seconds)]));
  const heatmap = Array.from({ length: 365 }, (_, index) => {
    const date = shiftDate(heatmapStart, index);
    return { date, seconds: byDate.get(date) ?? 0 };
  });
  let streakDate = byDate.get(today) ? today : shiftDate(today, -1);
  let streak = 0;
  while ((byDate.get(streakDate) ?? 0) > 0) { streak += 1; streakDate = shiftDate(streakDate, -1); }
  const row = totals.rows[0] ?? {};
  return {
    today_seconds: Number(row.today_seconds ?? 0), week_seconds: Number(row.week_seconds ?? 0),
    total_seconds: Number(row.total_seconds ?? 0), streak, heatmap,
  };
}

export async function queryFocusSessions(
  client: PoolClient, userId: string, options: FocusReadOptions, now = new Date(),
) {
  let channelId: string | undefined;
  if (options.channelSlug?.trim()) {
    const channel = await client.query(`SELECT c.id::text, CURRENT_TIMESTAMP AS _read_at FROM channels c
      WHERE c.slug = $2 AND (c.user_id = $1::bigint OR EXISTS (
        SELECT 1 FROM channel_memberships access_cm
        WHERE access_cm.channel_id = c.id AND access_cm.user_id = $1::bigint
      )) LIMIT 1`, [userId, options.channelSlug.trim()]);
    if (!channel.rows[0]) throw new ChannelNotFoundError(options.channelSlug);
    channelId = String(channel.rows[0].id);
  }

  const active = await client.query(`${SESSION_SELECT}
    WHERE f.user_id = $1::bigint AND f.status IN ('running', 'paused') LIMIT 1`, [userId]);
  let activeMembers: Record<string, unknown>[] = [];
  if (channelId) {
    const members = await client.query(`SELECT f.*, CURRENT_TIMESTAMP AS current_at,
      c.name AS channel_name, c.slug AS channel_slug, c.color AS channel_color,
      u.username, u.display_name
      FROM focus_sessions f
      JOIN channels c ON c.id = f.channel_id AND (c.user_id = $2::bigint OR EXISTS (
        SELECT 1 FROM channel_memberships viewer WHERE viewer.channel_id = c.id AND viewer.user_id = $2::bigint
      ))
      JOIN users u ON u.id = f.user_id
      LEFT JOIN channel_memberships cm ON cm.user_id = u.id AND cm.channel_id = f.channel_id
      WHERE f.channel_id = $1::bigint AND (cm.channel_id = $1::bigint OR c.user_id = f.user_id)
        AND f.status IN ('running', 'paused')
      ORDER BY f.started_at`, [channelId, userId]);
    activeMembers = members.rows.map((row) => sessionPayload(row, true, false));
  }
  const response: Record<string, unknown> = {
    active_session: active.rows[0] ? sessionPayload(active.rows[0]) : null,
    active_members: activeMembers,
  };
  if (options.includeSummary) response.summary = await focusSummary(client, userId, now);
  return response;
}

function shortLine(field: "intention" | "completion_note", value: unknown) {
  if (value === undefined) return null;
  if (typeof value !== "string" || value.includes("\0")) {
    throw new FocusSessionValidationError({ [field]: ["must be text"] });
  }
  const line = value.trim().replace(/[\r\n\u2028\u2029]/g, " ");
  if ([...line].length > 60) throw new FocusSessionValidationError({ [field]: ["maximum 60 characters"] });
  return line || null;
}

function optionalId(value: unknown): string | undefined {
  if (value == null || String(value).trim() === "") return undefined;
  const id = String(value).trim();
  return /^\d+$/.test(id) ? id : "invalid";
}

async function sessionById(client: PoolClient, userId: string, id: string) {
  const result = await client.query(`${SESSION_SELECT}
    WHERE f.id = $1::bigint AND f.user_id = $2::bigint LIMIT 1`, [id, userId]);
  if (!result.rows[0]) throw new FocusSessionNotFoundError(id);
  return result.rows[0];
}

export async function createFocusSession(client: PoolClient, userId: string, input: Record<string, unknown>) {
  const rawPlanned = Object.hasOwn(input, "planned_seconds") ? input.planned_seconds : 1_500;
  const plannedSeconds = typeof rawPlanned === "number" ? rawPlanned : Number(String(rawPlanned));
  if (!Number.isInteger(plannedSeconds) || plannedSeconds < 300 || plannedSeconds > 7_200) {
    throw new FocusSessionValidationError({ planned_seconds: ["must be in 300..7200"] });
  }
  const intention = shortLine("intention", input.intention);
  const channelId = optionalId(input.channel_id);
  const taskId = optionalId(input.task_id);
  await client.query("BEGIN");
  try {
    const active = await client.query("SELECT id FROM focus_sessions WHERE user_id = $1::bigint AND status IN ('running', 'paused') LIMIT 1", [userId]);
    if (active.rows[0]) throw new FocusSessionActiveConflictError();
    if (channelId) {
      const channel = channelId === "invalid" ? { rows: [] } : await client.query(`SELECT c.id FROM channels c
        WHERE c.id = $1::bigint AND (c.user_id = $2::bigint OR EXISTS (
          SELECT 1 FROM channel_memberships cm WHERE cm.channel_id = c.id AND cm.user_id = $2::bigint
        )) LIMIT 1`, [channelId, userId]);
      if (!channel.rows[0]) throw new ChannelNotFoundError(String(input.channel_id));
    }
    if (taskId) {
      const task = taskId === "invalid" ? { rows: [] } : await client.query(
        "SELECT id FROM tasks WHERE id = $1::bigint AND user_id = $2::bigint LIMIT 1", [taskId, userId],
      );
      if (!task.rows[0]) throw new FocusSessionNotFoundError(String(input.task_id));
    }
    const inserted = await client.query(`INSERT INTO focus_sessions
      (user_id, channel_id, task_id, planned_seconds, intention, status, started_at, created_at, updated_at)
      VALUES ($1::bigint, $2::bigint, $3::bigint, $4::integer, $5, 'running', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
      RETURNING id::text`, [userId, channelId, taskId, plannedSeconds, channelId ? intention : null]);
    const row = await sessionById(client, userId, String(inserted.rows[0].id));
    await client.query("COMMIT");
    return { data: sessionPayload(row) };
  } catch (error) {
    await client.query("ROLLBACK");
    if (error && typeof error === "object" && "code" in error && error.code === "23505") {
      throw new FocusSessionActiveConflictError();
    }
    throw error;
  }
}

export async function transitionFocusSession(
  client: PoolClient, userId: string, id: string, action: "pause" | "resume" | "complete", completionNote?: unknown,
) {
  const note = shortLine("completion_note", completionNote);
  if (!/^\d+$/.test(id)) throw new FocusSessionNotFoundError(id);
  await client.query("BEGIN");
  try {
    const locked = await client.query(
      `SELECT f.*, f.channel_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM channels c WHERE c.id=f.channel_id AND (c.user_id=f.user_id OR EXISTS (
          SELECT 1 FROM channel_memberships cm WHERE cm.channel_id=c.id AND cm.user_id=f.user_id
        ))
      ) AS departed FROM focus_sessions f WHERE f.id = $1::bigint AND f.user_id = $2::bigint FOR UPDATE OF f`, [id, userId],
    );
    const current = locked.rows[0];
    if (!current) throw new FocusSessionNotFoundError(id);
    if (action === "pause") {
      if (current.status === "completed") throw new FocusSessionInvalidTransitionError();
      if (current.status === "running") {
        await client.query(`UPDATE focus_sessions SET status = 'paused', paused_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
          WHERE id = $1::bigint AND user_id = $2::bigint`, [id, userId]);
      }
    } else if (action === "resume") {
      if (current.status === "completed") throw new FocusSessionInvalidTransitionError();
      if (current.status === "paused") {
        await client.query(`UPDATE focus_sessions SET status = 'running',
          paused_seconds = paused_seconds + GREATEST(FLOOR(EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - paused_at)))::integer, 0),
          paused_at = NULL, updated_at = CURRENT_TIMESTAMP
          WHERE id = $1::bigint AND user_id = $2::bigint`, [id, userId]);
      }
    } else if (current.status !== "completed") {
      // After leaving, only allow stopping the now personal timer, never posting to the room.
      if (current.departed && note) throw new FocusSessionNotFoundError(id);
      await client.query(`UPDATE focus_sessions SET status = 'completed',
        completion_note = $3, channel_id = CASE WHEN $4 THEN NULL ELSE channel_id END,
        intention = CASE WHEN $4 THEN NULL ELSE intention END,
        duration_seconds = LEAST(planned_seconds, GREATEST(
          FLOOR(EXTRACT(EPOCH FROM ((CASE WHEN status = 'paused' THEN paused_at ELSE CURRENT_TIMESTAMP END) - started_at)))::integer - paused_seconds, 0
        )), ended_at = CURRENT_TIMESTAMP, paused_at = NULL, updated_at = CURRENT_TIMESTAMP
        WHERE id = $1::bigint AND user_id = $2::bigint`,
      [id, userId, current.channel_id ? note : null, !!current.departed]);
    }
    const row = await sessionById(client, userId, id);
    await client.query("COMMIT");
    return { data: sessionPayload(row) };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}
