import type { PoolClient } from "pg";
import { generateProjectInviteToken } from "./project-invites.ts";

type DB = Pick<PoolClient, "query">;
export type CalendarShareRequest =
  | { action: "invite" | "create" | "revoke" | "members"; id: string }
  | { action: "remove"; id: string; userId: string }
  | { action: "preview" | "join"; token: string };

export class CalendarSharingError extends Error {
  status: number;
  constructor(status = 404) {
    super(status === 409 ? "無料で共有できるのは2人までです" :
      status === 503 ? "予定ラベルの共有は準備中です" : "予定ラベルまたは招待が見つかりません");
    this.status = status;
  }
}

export async function calendarFeatures(db: DB) {
  const result = await db.query(`SELECT to_regclass('public.calendar_list_memberships') IS NOT NULL
    AND to_regclass('public.calendar_list_invites') IS NOT NULL AS ready,
    (SELECT count(*)=2 FROM pg_attribute WHERE attrelid=to_regclass('public.memos')
      AND NOT attisdropped AND attname IN ('calendar_list_id','calendar_event_id')) AS has_memos,
    to_regclass('public.calendar_event_registrations') IS NOT NULL AND
    (SELECT count(*)=5 FROM pg_attribute WHERE attrelid=to_regclass('public.calendar_events') AND NOT attisdropped
      AND attname IN ('registration_enabled','capacity','public_slug','location','online_url')) AS registrations`);
  const sharing = result.rows[0]?.ready === true;
  return { sharing, registrations: result.rows[0]?.registrations === true, memos: sharing && result.rows[0]?.has_memos === true };
}

export async function sharingReady(db: DB) {
  return (await calendarFeatures(db)).sharing;
}

function validId(id: string) {
  return /^[1-9]\d{0,18}$/.test(id) && BigInt(id) <= 9223372036854775807n;
}

async function preview(db: DB, user: string, token: string) {
  const { rows: [row] } = await db.query(`SELECT l.name, u.username AS owner_name,
      l.user_id=$2 OR COALESCE(m.user_id=$2,false) AS already_member, m.user_id IS NOT NULL AS full
    FROM calendar_list_invites i JOIN calendar_lists l ON l.id=i.calendar_list_id
    JOIN users u ON u.id=l.user_id
    LEFT JOIN calendar_list_memberships m ON m.calendar_list_id=l.id WHERE i.token=$1`, [token, user]);
  if (!row) throw new CalendarSharingError();
  return row;
}

async function join(db: DB, user: string, token: string) {
  const { rows: [list] } = await db.query(`SELECT l.id,l.user_id FROM calendar_lists l
    JOIN calendar_list_invites i ON i.calendar_list_id=l.id WHERE i.token=$1 FOR UPDATE OF l`, [token]);
  if (!list) throw new CalendarSharingError();
  // A concurrent revoke or join may have committed while waiting for the list lock.
  const { rows: [seat] } = await db.query(`SELECT count(m.user_id)::int AS used,
      bool_or(m.user_id=$3) AS joined FROM calendar_list_invites i
    LEFT JOIN calendar_list_memberships m USING(calendar_list_id)
    WHERE i.calendar_list_id=$1 AND i.token=$2 GROUP BY i.calendar_list_id`, [list.id, token, user]);
  if (!seat) throw new CalendarSharingError();
  const already = String(list.user_id) === user || seat.joined === true;
  if (!already) {
    if (seat.used >= 1) throw new CalendarSharingError(409);
    await db.query("INSERT INTO calendar_list_memberships(calendar_list_id,user_id) VALUES($1,$2)", [list.id, user]);
  }
  return { id: String(list.id), already_member: already };
}

async function members(db: DB, user: string, id: string) {
  const { rows } = await db.query(`SELECT u.id::text, u.username, u.public_id,
      CASE WHEN l.user_id=u.id THEN 'owner' ELSE 'member' END AS role
    FROM calendar_lists l LEFT JOIN calendar_list_memberships m ON m.calendar_list_id=l.id
    JOIN users u ON u.id IN (l.user_id,m.user_id)
    WHERE l.id=$1 AND $2::bigint IN (l.user_id,m.user_id) ORDER BY l.user_id=u.id DESC`, [id,user]);
  if (!rows.length) throw new CalendarSharingError();
  return { members: rows };
}

// Never transfer private events into a second shared list or one with an outstanding invitation.
export async function privateReplacement(db: DB, user: string, exclude: string, name = "マイカレンダー") {
  const { rows: [list] } = await db.query(`SELECT id,name,color,visible FROM calendar_lists l
    WHERE user_id=$1 AND id<>$2
      AND NOT EXISTS (SELECT FROM calendar_list_memberships WHERE calendar_list_id=l.id)
      AND NOT EXISTS (SELECT FROM calendar_list_invites WHERE calendar_list_id=l.id)
    ORDER BY created_at,id LIMIT 1 FOR UPDATE`, [user, exclude]);
  if (list && !(await db.query(`SELECT FROM calendar_list_memberships WHERE calendar_list_id=$1
    UNION ALL SELECT FROM calendar_list_invites WHERE calendar_list_id=$1`, [list.id])).rowCount) return list;
  for (const candidate of [name, name + " " + crypto.randomUUID().slice(0, 8)]) {
    const { rows: [created] } = await db.query(`INSERT INTO calendar_lists(user_id,name,color,visible,created_at,updated_at)
      VALUES($1,$2,'indigo',true,now(),now()) ON CONFLICT(user_id,name) DO NOTHING
      RETURNING id,name,color,visible`, [user, candidate]);
    if (created) return created;
  }
  throw new CalendarSharingError(503);
}

async function detach(db: DB, id: string, user: string) {
  const replacement = await privateReplacement(db, user, id);
  await db.query("UPDATE calendar_events SET calendar_list_id=$3 WHERE calendar_list_id=$1 AND user_id=$2", [id,user,replacement.id]);
  await db.query("DELETE FROM calendar_list_memberships WHERE calendar_list_id=$1 AND user_id=$2", [id,user]);
  await db.query("DELETE FROM calendar_list_invites WHERE calendar_list_id=$1", [id]);
  return { replacement_list: { ...replacement, id: String(replacement.id) } };
}

// Called only inside the list deletion / withdrawal transaction, after locking the list.
export async function releaseCalendar(db: DB, id: string) {
  const { rows } = await db.query("SELECT user_id FROM calendar_list_memberships WHERE calendar_list_id=$1", [id]);
  if (rows.length) await detach(db, id, String(rows[0].user_id));
  else await db.query("DELETE FROM calendar_list_invites WHERE calendar_list_id=$1", [id]);
}

export async function withdrawCalendarShares(db: DB, user: string) {
  if (!await sharingReady(db)) return;
  // Lock even unshared owned lists so a pending join cannot race the account deletion.
  await db.query(`SELECT l.id FROM calendar_lists l
    WHERE l.user_id=$1 OR EXISTS (SELECT FROM calendar_list_memberships m WHERE m.calendar_list_id=l.id AND m.user_id=$1)
    ORDER BY l.id FOR UPDATE`, [user]);
  const { rows } = await db.query(`SELECT l.id, m.user_id FROM calendar_lists l
    JOIN calendar_list_memberships m ON m.calendar_list_id=l.id WHERE l.user_id=$1`, [user]);
  for (const row of rows) await detach(db, row.id, String(row.user_id));
  await db.query(`DELETE FROM calendar_list_invites WHERE created_by_id=$1
    OR calendar_list_id IN (SELECT calendar_list_id FROM calendar_list_memberships WHERE user_id=$1)`, [user]);
  await db.query("DELETE FROM calendar_list_memberships WHERE user_id=$1", [user]);
}

async function change(db: DB, user: string, request: CalendarShareRequest) {
  if (request.action === "join") return join(db, user, request.token);
  if (!("id" in request)) throw new CalendarSharingError();
  const { id, action } = request;
  const { rows: [list] } = await db.query(`SELECT user_id FROM calendar_lists l WHERE id=$1 AND
    (user_id=$2 OR ($3 AND EXISTS (SELECT FROM calendar_list_memberships m WHERE m.calendar_list_id=l.id AND m.user_id=$2)))
    FOR UPDATE`, [id,user,action === "remove"]);
  if (!list) throw new CalendarSharingError();
  const owner = String(list.user_id) === user;
  if (action === "remove") {
    if (!validId(request.userId) || (!owner && request.userId !== user)
      || !(await db.query("SELECT FROM calendar_list_memberships WHERE calendar_list_id=$1 AND user_id=$2", [id,request.userId])).rowCount)
      throw new CalendarSharingError();
    const result = await detach(db, id, request.userId);
    return owner ? {} : result;
  }
  if (!owner) throw new CalendarSharingError();
  if (action === "revoke") {
    await db.query("DELETE FROM calendar_list_invites WHERE calendar_list_id=$1", [id]);
    return {};
  }
  if ((await db.query("SELECT FROM calendar_list_memberships WHERE calendar_list_id=$1", [id])).rowCount)
    throw new CalendarSharingError(409);
  const existing = await db.query("SELECT token FROM calendar_list_invites WHERE calendar_list_id=$1", [id]);
  if (existing.rows.length) return { invite: existing.rows[0] };
  const { rows: [invite] } = await db.query(`INSERT INTO calendar_list_invites(calendar_list_id,created_by_id,token)
    VALUES($1,$2,$3) RETURNING token`, [id,user,generateProjectInviteToken()]);
  return { invite };
}

export async function shareCalendar(db: DB, user: string, request: CalendarShareRequest) {
  if ("id" in request && !validId(request.id)) throw new CalendarSharingError();
  if ("token" in request && !/^[1-9A-HJ-NP-Za-km-z]{24}$/.test(request.token)) throw new CalendarSharingError();
  if (!await sharingReady(db)) throw new CalendarSharingError(503);
  if (request.action === "preview") return preview(db, user, request.token);
  if (request.action === "members") return members(db, user, request.id);
  if (request.action === "invite") {
    const { rows: [row] } = await db.query(`SELECT i.token FROM calendar_lists l
      LEFT JOIN calendar_list_invites i ON i.calendar_list_id=l.id WHERE l.id=$1 AND l.user_id=$2`, [request.id,user]);
    if (!row) throw new CalendarSharingError();
    return { invite: row.token ? row : null };
  }
  await db.query("BEGIN");
  try {
    const result = await change(db, user, request);
    await db.query("COMMIT");
    return result;
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}
