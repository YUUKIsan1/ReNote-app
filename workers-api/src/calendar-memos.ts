import type { PoolClient, QueryResultRow } from "pg";
import { calendarFeatures, privateReplacement } from "./calendar-sharing.ts";

export type CalendarMemoTarget = { kind: "lists" | "events"; id: string };
export class CalendarMemoError extends Error {
  status: number;
  constructor(status = 404) {
    super(status === 503 ? "カレンダーのメモは準備中です" :
      status === 422 ? "メモの本文を入力してください" : "見つかりません");
    this.status = status;
  }
}

// Follow the current event list, never a list supplied by the caller.
// Following an account or having access to another event is insufficient.
const listAccess = `l.user_id=$2 OR EXISTS (SELECT FROM calendar_list_memberships lm
  WHERE lm.calendar_list_id=l.id AND lm.user_id=$2)`;
const targets = {
  lists: {
    column: "calendar_list_id",
    query: `SELECT l.id, l.id AS list_id FROM calendar_lists l WHERE l.id=$1 AND (${listAccess})`,
  },
  events: {
    column: "calendar_event_id",
    query: `SELECT e.id, l.id AS list_id FROM calendar_events e JOIN calendar_lists l ON l.id=e.calendar_list_id
      WHERE e.id=$1 AND (e.user_id=$2 OR ${listAccess} OR EXISTS (SELECT FROM calendar_event_participants p
        WHERE p.calendar_event_id=e.id AND p.user_id=$2))`,
  },
};

function payload(row: QueryResultRow, user: string) {
  return {
    id: String(row.id), memo_text: row.memo_text, created_at: new Date(row.created_at).toISOString(),
    author: { username: row.username }, can_edit: String(row.user_id) === user,
  };
}

export async function calendarMemos(db: PoolClient, user: string, target: CalendarMemoTarget, input?: unknown) {
  if (!/^[1-9]\d{0,18}$/.test(target.id) || BigInt(target.id) > 9223372036854775807n) throw new CalendarMemoError();
  if (!(await calendarFeatures(db)).memos) throw new CalendarMemoError(503);
  const { column, query } = targets[target.kind];
  const params = [target.id, user];
  if (input === undefined) {
    // One snapshot for visibility and content. A null memo means an accessible empty target.
    const { rows } = await db.query(`SELECT m.id,m.user_id,m.memo_text,m.created_at,u.username
      FROM (${query}) t LEFT JOIN memos m ON m.${column}=t.id LEFT JOIN users u ON u.id=m.user_id
      ORDER BY m.created_at DESC,m.id DESC`, params);
    if (!rows.length) throw new CalendarMemoError();
    return { memos: rows.filter(row => row.id != null).map(row => payload(row, user)) };
  }

  await db.query("BEGIN");
  try {
    // Same lock order as list removal and event writes. Recheck membership and
    // participants in a fresh snapshot after any wait, including concurrent moves.
    const { rows: [locked] } = await db.query(`${query} FOR SHARE OF l`, params);
    if (!locked) throw new CalendarMemoError();
    if (target.kind === "events") {
      const event = await db.query("SELECT id FROM calendar_events WHERE id=$1 AND calendar_list_id=$2 FOR SHARE", [target.id, locked.list_id]);
      if (!event.rowCount) throw new CalendarMemoError();
    }
    const text = input && typeof input === "object" && "memo_text" in input && typeof input.memo_text === "string"
      && Object.keys(input).length === 1 ? input.memo_text.trim() : "";
    if (!text) throw new CalendarMemoError(422);
    const { rows: [row] } = await db.query(`WITH inserted AS (
        INSERT INTO memos(user_id,${column},memo_text,created_at,updated_at)
        SELECT $2,t.id,$3,now(),now() FROM (${query}) t WHERE t.list_id=$4
        RETURNING id,user_id,memo_text,created_at
      ) SELECT i.*,u.username FROM inserted i JOIN users u ON u.id=i.user_id`, [...params, text, locked.list_id]);
    if (!row) throw new CalendarMemoError();
    await db.query("COMMIT");
    return { memo: payload(row, user) };
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

// Only explicit label deletion moves notes. On account withdrawal, SET NULL
// instead preserves surviving authors' notes as personal memos.
export async function moveListMemos(db: PoolClient, id: string, owner: string, replacement: string) {
  const { rows } = await db.query("SELECT DISTINCT user_id FROM memos WHERE calendar_list_id=$1 ORDER BY user_id", [id]);
  for (const row of rows) {
    const author = String(row.user_id);
    const destination = author === owner ? replacement : (await privateReplacement(db, author, id)).id;
    await db.query("UPDATE memos SET calendar_list_id=$3 WHERE calendar_list_id=$1 AND user_id=$2", [id, author, destination]);
  }
}
