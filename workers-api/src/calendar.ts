import { moveListMemos } from "./calendar-memos.ts";
import { privateReplacement, releaseCalendar, calendarFeatures } from "./calendar-sharing.ts";
import type { PoolClient } from "pg";

const DAY_MS = 86_400_000;
const CALENDAR_COLORS = new Set(["brand", "muted", "indigo", "emerald", "amber", "rose", "sky", "violet", "slate"]);

export class CalendarListNotFoundError extends Error {
  constructor() { super("Couldn't find CalendarList"); this.name = "CalendarListNotFoundError"; }
}
export class CalendarListValidationError extends Error {
  details: Record<string, string[]>;
  constructor(message: string, details: Record<string, string[]>) { super(message); this.name = "CalendarListValidationError"; this.details = details; }
}
export class CalendarParticipantNotFoundError extends Error {
  constructor() { super("Couldn't find CalendarEventParticipant"); this.name = "CalendarParticipantNotFoundError"; }
}
export class CalendarResponseRequestError extends Error {
  constructor() { super("param is missing or the value is empty or invalid: response_status"); this.name = "CalendarResponseRequestError"; }
}

export async function respondToCalendarEvent(client: PoolClient, userId: string, eventId: string, rawStatus: unknown) {
  const status = typeof rawStatus === "string" ? rawStatus : "";
  if (!new Set(["accepted", "declined"]).has(status)) throw new CalendarResponseRequestError();
  const result = await client.query(`UPDATE calendar_event_participants
    SET response_status = $3, updated_at = NOW()
    WHERE calendar_event_id = $1::bigint AND user_id = $2::bigint
    RETURNING calendar_event_id, response_status`, [eventId, userId, status]);
  if (!result.rows[0]) throw new CalendarParticipantNotFoundError();
  return { event: { id: String(result.rows[0].calendar_event_id) }, response_status: result.rows[0].response_status };
}

function listPayload(row: Record<string, unknown>) {
  return { id: String(row.id), name: row.name, color: row.color, visible: row.visible };
}

function listError(error: unknown): never {
  if ((error as { code?: string })?.code === "23505") throw new CalendarListValidationError("Name has already been taken", { name: ["has already been taken"] });
  throw error;
}

export async function createCalendarList(client: PoolClient, userId: string, input: Record<string, unknown>) {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  const color = input.color == null ? "brand" : String(input.color);
  const visible = input.visible == null ? true : Boolean(input.visible);
  if (!name) throw new CalendarListValidationError("Name can't be blank", { name: ["can't be blank"] });
  if (!CALENDAR_COLORS.has(color)) throw new CalendarListValidationError("Color is not included in the list", { color: ["is not included in the list"] });
  try {
    const result = await client.query(`INSERT INTO calendar_lists (user_id, name, color, visible, created_at, updated_at)
      VALUES ($1::bigint, $2, $3, $4, NOW(), NOW()) RETURNING id, name, color, visible`, [userId, name, color, visible]);
    return { list: listPayload(result.rows[0]) };
  } catch (error) { return listError(error); }
}

export async function updateCalendarList(client: PoolClient, userId: string, id: string, input: Record<string, unknown>) {
  const name = input.name === undefined ? null : typeof input.name === "string" ? input.name.trim() : "";
  const color = input.color === undefined ? null : String(input.color ?? "");
  const visible = input.visible === undefined ? null : Boolean(input.visible);
  if (name === "") throw new CalendarListValidationError("Name can't be blank", { name: ["can't be blank"] });
  if (color !== null && !CALENDAR_COLORS.has(color)) throw new CalendarListValidationError("Color is not included in the list", { color: ["is not included in the list"] });
  try {
    const result = await client.query(`UPDATE calendar_lists SET name = COALESCE($3, name), color = COALESCE($4, color),
      visible = COALESCE($5, visible), updated_at = NOW()
      WHERE id = $1::bigint AND user_id = $2::bigint RETURNING id, name, color, visible`, [id, userId, name, color, visible]);
    if (!result.rows[0]) throw new CalendarListNotFoundError();
    return { list: listPayload(result.rows[0]) };
  } catch (error) { if (error instanceof CalendarListNotFoundError) throw error; return listError(error); }
}

export async function deleteCalendarList(client: PoolClient, userId: string, id: string) {
  await client.query("BEGIN");
  try {
    const target = (await client.query(`SELECT id, name FROM calendar_lists
      WHERE id = $1::bigint AND user_id = $2::bigint FOR UPDATE`, [id, userId])).rows[0];
    if (!target) throw new CalendarListNotFoundError();
    const { sharing, memos } = await calendarFeatures(client);
    if (sharing) await releaseCalendar(client, id);
    const fallback = target.name === "マイカレンダー" ? "予定" : "マイカレンダー";
    let replacement = sharing ? await privateReplacement(client, userId, id, fallback) : (await client.query(`SELECT id, name, color, visible FROM calendar_lists
      WHERE user_id = $1::bigint AND id <> $2::bigint ORDER BY created_at ASC LIMIT 1 FOR UPDATE`, [userId, id])).rows[0];
    if (!replacement) {
      replacement = (await client.query(`INSERT INTO calendar_lists (user_id, name, color, visible, created_at, updated_at)
        VALUES ($1::bigint, $2, 'indigo', TRUE, NOW(), NOW()) RETURNING id, name, color, visible`, [userId, fallback])).rows[0];
    }
    await client.query("UPDATE calendar_events SET calendar_list_id = $1::bigint WHERE calendar_list_id = $2::bigint AND user_id = $3::bigint", [replacement.id, id, userId]);
    if (memos) await moveListMemos(client, id, userId, replacement.id);
    await client.query("DELETE FROM calendar_lists WHERE id = $1::bigint AND user_id = $2::bigint", [id, userId]);
    await client.query("COMMIT");
    return { replacement_list: listPayload(replacement) };
  } catch (error) { await client.query("ROLLBACK"); throw error; }
}

export function calendarRange(startValue?: string, endValue?: string, now = new Date()) {
  const railsTime = (value?: string) => {
    if (!value) return null;
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return new Date(`${value}T00:00:00+09:00`);
    return new Date(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : `${value}+09:00`);
  };
  const explicitStart = railsTime(startValue);
  const formatter = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit" });
  const parts = Object.fromEntries(formatter.formatToParts(now).map((part) => [part.type, part.value]));
  const fallbackStart = new Date(`${parts.year}-${parts.month}-01T00:00:00+09:00`);
  const start = explicitStart && !Number.isNaN(explicitStart.getTime()) ? explicitStart : fallbackStart;
  const explicitEnd = railsTime(endValue);
  const end = explicitEnd && !Number.isNaN(explicitEnd.getTime()) ? explicitEnd : new Date(start.getTime() + 31 * DAY_MS);
  return { startAt: start.toISOString(), endAt: end.toISOString() };
}

function iso(value: unknown) { return value instanceof Date ? value.toISOString() : String(value); }
function ownerPerson(row: Record<string, unknown>) {
  const username = String(row.username ?? "");
  return { id: String(row.owner_id), username, public_id: row.public_id,
    initials: [...username].slice(0, 2).join("").toUpperCase() || "U" };
}
function participant(row: Record<string, unknown>) {
  const username = String(row.username ?? "");
  return { id: String(row.user_id), username, public_id: row.public_id,
    initials: [...username].slice(0, 2).join("").toUpperCase() || "U",
    ...(row.response_status ? { response_status: row.response_status } : {}) };
}

async function detailedEvents(client: PoolClient, userId: string, range: { startAt: string; endAt: string }, shared: boolean, sharing = false) {
  const condition = shared
    ? `e.user_id <> $1::bigint AND (EXISTS (SELECT 1 FROM calendar_event_participants mine
        WHERE mine.calendar_event_id = e.id AND mine.user_id = $1::bigint)
        ${sharing ? `OR cl.user_id = $1::bigint OR EXISTS (SELECT FROM calendar_list_memberships m
          WHERE m.calendar_list_id=cl.id AND m.user_id=$1::bigint)` : ""})`
    : "e.user_id = $1::bigint";
  const result = await client.query(`SELECT e.id, e.title, e.description, e.start_at, e.end_at,
      e.calendar_list_id, e.google_event_id, e.meet_candidates, cl.name AS calendar_list_name, cl.color, e.user_id AS owner_id,
      u.username, u.public_id,
      (SELECT mine.response_status FROM calendar_event_participants mine
       WHERE mine.calendar_event_id = e.id AND mine.user_id = $1::bigint) AS participant_response_status,
      (e.user_id = $1::bigint) AS can_edit
    FROM calendar_events e JOIN calendar_lists cl ON cl.id = e.calendar_list_id JOIN users u ON u.id = e.user_id
    WHERE ${condition} AND e.start_at < $3::timestamptz AND e.end_at > $2::timestamptz
    ORDER BY e.start_at ASC`, [userId, range.startAt, range.endAt]);
  const ids = result.rows.map((row) => row.id);
  const participantRows = ids.length ? (await client.query(`SELECT cep.calendar_event_id AS event_id, u.id AS user_id, u.username, u.public_id,
    cep.response_status
    FROM calendar_event_participants cep JOIN users u ON u.id = cep.user_id
    WHERE cep.calendar_event_id = ANY($1::bigint[]) ORDER BY cep.created_at ASC`, [ids])).rows : [];
  return result.rows.map((row) => ({
    id: String(row.id), source: "calendar", title: row.title, description: row.description,
    start_at: iso(row.start_at), end_at: iso(row.end_at), calendar_list_id: String(row.calendar_list_id),
    calendar_list_name: row.calendar_list_name, color: row.color, owner: ownerPerson(row), google_event_id: row.can_edit ? row.google_event_id ?? null : null,
    meet_candidates: Array.isArray(row.meet_candidates) ? row.meet_candidates.map((item: unknown) => new Date(String(item)).toISOString()) : [],
    participants: participantRows.filter((item) => String(item.event_id) === String(row.id)).map(participant),
    participant_response_status: row.participant_response_status, can_edit: row.can_edit, busy_only: false,
  }));
}

export async function queryCalendar(
  client: PoolClient,
  userId: string,
  range: { startAt: string; endAt: string },
  filters: { projectId?: string } = {},
) {
  await client.query(`INSERT INTO calendar_lists (user_id, name, color, visible, created_at, updated_at)
    VALUES ($1::bigint, 'マイカレンダー', 'brand', TRUE, NOW(), NOW())
    ON CONFLICT (user_id, name) DO NOTHING`, [userId]);
  const { sharing, memos, registrations } = await calendarFeatures(client);
  const lists = (await client.query(sharing ? `SELECT l.id,l.name,l.color,l.visible,
      CASE WHEN l.user_id=$1 THEN 'owner' ELSE 'member' END AS role,
      m.user_id IS NOT NULL AS shared
    FROM calendar_lists l LEFT JOIN calendar_list_memberships m ON m.calendar_list_id=l.id
    WHERE l.user_id=$1 OR m.user_id=$1
    ORDER BY (m.user_id IS NOT NULL), (l.user_id=$1) DESC, l.created_at,l.id`
    : `SELECT id, name, color, visible FROM calendar_lists
       WHERE user_id=$1::bigint ORDER BY created_at ASC`, [userId])).rows.map((row) => ({
      ...listPayload(row), ...(memos ? { memos_enabled: true } : {}), ...(sharing ? { role: row.role, shared: row.shared } : {}),
    }));
  const requestedProjectId = filters.projectId?.trim();
  const projectId = requestedProjectId && /^\d+$/.test(requestedProjectId)
    && BigInt(requestedProjectId) > 0n && BigInt(requestedProjectId) <= 9_223_372_036_854_775_807n
    ? requestedProjectId
    : null;
  if (requestedProjectId && !projectId) return { lists, events: [], connections: [] };

  if (projectId) {
    const tasks = (await client.query(`SELECT t.id, t.title, t.objective, t.scheduled_at, t.time_budget_minutes,
        u.id AS owner_id, u.username, u.public_id FROM tasks t JOIN users u ON u.id = t.user_id
      WHERE t.scheduled_at >= $2::timestamptz AND t.scheduled_at < $3::timestamptz
        AND t.project_id = $4::bigint
        AND EXISTS (
          SELECT 1 FROM projects vis
          LEFT JOIN project_memberships pm ON pm.project_id = vis.id
          WHERE vis.id = t.project_id AND (vis.user_id = $1::bigint OR pm.user_id = $1::bigint)
        )
      ORDER BY t.scheduled_at ASC`, [userId, range.startAt, range.endAt, projectId])).rows.map(taskCalendarEvent);
    return { lists, events: tasks, connections: [] };
  }

  const own = await detailedEvents(client, userId, range, false);
  const shared = await detailedEvents(client, userId, range, true, sharing);
  const detailedIds = new Set([...own, ...shared].map(event => event.id));
  const tasks = (await client.query(`SELECT t.id, t.title, t.objective, t.scheduled_at, t.time_budget_minutes,
      u.id AS owner_id, u.username, u.public_id FROM tasks t JOIN users u ON u.id = t.user_id
    WHERE t.user_id = $1::bigint AND t.scheduled_at >= $2::timestamptz AND t.scheduled_at < $3::timestamptz
    ORDER BY t.scheduled_at ASC`, [userId, range.startAt, range.endAt])).rows.map(taskCalendarEvent);
  const busy = (await client.query(`SELECT e.id, e.start_at, e.end_at, u.id AS owner_id, u.username, u.public_id
    FROM calendar_events e JOIN users u ON u.id = e.user_id JOIN follows f ON f.followee_id = e.user_id
    WHERE f.follower_id = $1::bigint AND e.visibility = 'busy'
      AND NOT EXISTS (SELECT 1 FROM calendar_event_participants cep WHERE cep.calendar_event_id = e.id AND cep.user_id = $1::bigint)
      AND e.start_at < $3::timestamptz AND e.end_at > $2::timestamptz ORDER BY e.start_at ASC`,
  [userId, range.startAt, range.endAt])).rows.filter(row => !detailedIds.has(String(row.id))).map((row) => ({
    id: `busy-${row.id}`, source: "busy", title: "予定あり", description: "", start_at: iso(row.start_at), end_at: iso(row.end_at),
    calendar_list_id: null, calendar_list_name: `@${row.username} の予定`, color: "muted", owner: ownerPerson(row),
    participants: [], participant_response_status: null, can_edit: false, busy_only: true,
  }));
  const connections = (await client.query(`SELECT f.id, f.created_at AS connected_at, u.id AS user_id, u.username, u.public_id
    FROM follows f JOIN users u ON u.id = f.followee_id WHERE f.follower_id = $1::bigint
    ORDER BY f.created_at DESC LIMIT 100`, [userId])).rows.map((row) => ({
      id: String(row.id), connected_at: iso(row.connected_at), user: participant(row),
    }));
  const detailed = [...own, ...shared].map(event => ({
    ...event, ...(memos ? { memos_enabled: true } : {}),
    ...(registrations && event.can_edit ? { can_manage_registration: true } : {}),
  }));
  return { lists, events: [...detailed, ...tasks, ...busy], connections };
}

function taskCalendarEvent(row: Record<string, unknown>) {
  const start = new Date(String(row.scheduled_at));
  return { id: `task-${row.id}`, source: "task", task_id: String(row.id), title: row.title,
    description: row.objective, start_at: start.toISOString(),
    end_at: new Date(start.getTime() + Number(row.time_budget_minutes) * 60_000).toISOString(),
    calendar_list_id: null, calendar_list_name: "AIタスク", color: "brand", owner: ownerPerson(row),
    participants: [], participant_response_status: null, can_edit: false, busy_only: false };
}
